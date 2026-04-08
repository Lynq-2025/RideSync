from dotenv import load_dotenv
load_dotenv()

from fastapi import FastAPI, Request
from datetime import datetime, timezone
import requests
import uvicorn
from openai import OpenAI
from supabase import create_client, Client
import os
import json

app = FastAPI()

# --- Groq (LLM) client ---
client = OpenAI(
    api_key=os.environ["GROQ_API_KEY"],
    base_url="https://api.groq.com/openai/v1"
)

# --- Supabase client ---
SUPABASE_URL = os.environ["SUPABASE_URL"]
SUPABASE_KEY = os.environ["SUPABASE_SERVICE_KEY"]
supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)

# Address of your Node.js server
RIDESYNC_URL = "http://localhost:3002/send"

# The memory bank
MAX_MEMORY = 50
group_chat_history = []


PARSE_PROMPT = """
You are a structured data extractor for a college ride-pooling WhatsApp group.
Given a WhatsApp message, extract ride-related information and return ONLY valid JSON — no explanation, no markdown.
JSON schema:
{
  "is_trip_post": true or false,
  "post_type": "offer" | "request" | "unknown",
  "sender_name": string or null,
  "phone_number": string or null,
  "origin": string or null,
  "destination": string or null,
  "travel_mode": "bus" | "car" | "unknown" | null,
  "leave_time": string or null
}
Rules:
- Set is_trip_post to false if the message is casual chat, a question, or unrelated to travel.
- leave_time: preserve natural language as-is (e.g. "tmrw 6pm", "Saturday morning").
- If a field cannot be determined, use null.
- Return ONLY the JSON object. No other text.
"""


# ---------------------------------------------------------
# HELPERS
# ---------------------------------------------------------
def parse_trip_from_message(sender_name: str, text: str) -> dict | None:
    """
    Calls the LLM to parse a group message into structured trip data.
    Returns a dict if it's a trip post, else None.
    """
    try:
        response = client.chat.completions.create(
            model="llama-3.3-70b-versatile",
            messages=[
                {"role": "system", "content": PARSE_PROMPT},
                {"role": "user", "content": f"Sender: {sender_name}\nMessage: {text}"}
            ],
            temperature=0,
        )
        raw = response.choices[0].message.content.strip()
        parsed = json.loads(raw)

        if not parsed.get("is_trip_post"):
            return None

        return parsed

    except Exception as e:
        print(f"Parse error: {e}")
        return None


def save_trip_to_supabase(parsed: dict, sender_name: str, raw_message: str, whatsapp_message_id: str | None):
    """
    Inserts one row into the trips table.
    """
    row = {
        "sender_name":          parsed.get("sender_name") or sender_name,
        "phone_number":         parsed.get("phone_number"),
        "origin":               parsed.get("origin"),
        "destination":          parsed.get("destination"),
        "travel_mode":          parsed.get("travel_mode"),
        "leave_time":           parsed.get("leave_time"),
        "post_type":            parsed.get("post_type", "unknown"),
        "status":               "open",
        "raw_message":          raw_message,
        "whatsapp_message_id":  whatsapp_message_id,
    }
    try:
        supabase.table("trips").insert(row).execute()
        print(f"Trip saved: {row['origin']} → {row['destination']} ({row['post_type']})")
    except Exception as e:
        print(f"Supabase insert error: {e}")


# ---------------------------------------------------------
# WEBHOOK
# ---------------------------------------------------------
@app.post("/webhook")
async def handle_whatsapp_event(request: Request):
    data = await request.json()

    event_type = data.get("type")
    text = data.get("text", "")

    # ---------------------------------------------------------
    # ACTION: LEARN + PARSE (From Group Chat)
    # ---------------------------------------------------------
    if event_type == "group_sync":
        sender_name = data.get("senderName", "Unknown")
        message_id  = data.get("messageId")

        # 1. Save to rolling memory (for DM Q&A)
        log_entry = f"{sender_name} said: {text}"
        group_chat_history.append(log_entry)
        if len(group_chat_history) > MAX_MEMORY:
            group_chat_history.pop(0)

        # 2. Try to parse as a trip post and persist to Supabase
        parsed = parse_trip_from_message(sender_name, text)
        if parsed:
            save_trip_to_supabase(parsed, sender_name, text, message_id)

        return {"status": "logged_silently"}

    # ---------------------------------------------------------
    # ACTION: RESPOND (To Private DM)
    # ---------------------------------------------------------
    elif event_type == "dm_request":
        sender_jid = data.get("senderJID")

        transcript = "\n".join(group_chat_history)

        system_prompt = f"""
        You are the RideSync bot. Your job is to answer questions based ONLY on the recent activity in the main group chat.

        Here is the transcript of the last {MAX_MEMORY} messages from the group:
        --- START TRANSCRIPT ---
        {transcript if transcript else "No messages in memory yet."}
        --- END TRANSCRIPT ---

        The user is asking you a question in a private DM.
        Answer them concisely. If they ask about something that isn't in the transcript, explicitly say you haven't seen anyone mention that recently.
        """

        print("🤖 Generating reply...")

        try:
            response = client.chat.completions.create(
                model="llama-3.3-70b-versatile",
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": text}
                ]
            )
            ai_answer = response.choices[0].message.content
        except Exception as e:
            ai_answer = "Sorry, my AI brain is experiencing an error right now."
            print(f"⚠️  LLM Error: {e}")

        payload = {"to": sender_jid, "text": ai_answer}
        requests.post(RIDESYNC_URL, json=payload)

        return {"status": "dm_replied"}

    elif event_type == "message_deleted":
        message_id = data.get("messageId")
        try:
            supabase.table("trips") \
                .update({"deleted_at": datetime.now(timezone.utc).isoformat()}) \
                .eq("whatsapp_message_id", message_id) \
                .execute()
            print(f"🗑️  Marked trip deleted: {message_id}")
        except Exception as e:
            print(f"⚠️  Delete update error: {e}")

        return {"status": "deletion_handled"}

    return {"status": "ignored"}


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=5001)