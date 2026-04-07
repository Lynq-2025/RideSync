from fastapi import FastAPI, Request
import requests
import uvicorn
from openai import OpenAI
import os

app = FastAPI()
client = OpenAI(
    api_key="GROK_API_KEY",
    base_url="https://api.groq.com/openai/v1"
)

# Address of your Node.js server
RIDESYNC_URL = "http://localhost:3002/send"

# The memory bank
MAX_MEMORY = 50
group_chat_history = []

@app.post("/webhook")
async def handle_whatsapp_event(request: Request):
    data = await request.json()
    
    event_type = data.get("type")
    text = data.get("text", "")

    # ---------------------------------------------------------
    # ACTION: LEARN (From Group Chat)
    # ---------------------------------------------------------
    if event_type == "group_sync":
        sender_name = data.get("senderName", "Unknown")
        
        # Save to memory
        log_entry = f"{sender_name} said: {text}"
        group_chat_history.append(log_entry)
        
        # Keep list to 50 items
        if len(group_chat_history) > MAX_MEMORY:
            group_chat_history.pop(0)
            
        # Return OK, but do NOT send a message back!
        return {"status": "logged_silently"}

    # ---------------------------------------------------------
    # ACTION: RESPOND (To Private DM)
    # ---------------------------------------------------------
    elif event_type == "dm_request":
        sender_jid = data.get("senderJID")
        
        # Compile memory into a script for the AI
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
            print(f"OpenAI Error: {e}")

        # Push the AI's answer back to the Node.js server
        payload = {
            "to": sender_jid, 
            "text": ai_answer
        }
        requests.post(RIDESYNC_URL, json=payload)

        return {"status": "dm_replied"}

    return {"status": "ignored"}

if __name__ == "__main__":
    # Running on 5001 to avoid macOS port 5000 conflict
    uvicorn.run(app, host="0.0.0.0", port=5001)