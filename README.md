# twilio-mcp

MCP server (Node/TypeScript, Streamable HTTP) exposing Twilio tools:

- send_sms: send SMS/MMS
- get_message: fetch message status by SID
- list_messages: list recent messages with filters
- make_call: place a voice call (text-to-speech or TwiML URL)
- lookup_phone_number: Twilio Lookup v2 validation and line type

Endpoints: POST /mcp (MCP), GET /health.

Environment variables: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER, MCP_AUTH_TOKEN (optional bearer token for /mcp), PORT.

Scripts: npm install, npm run build, npm start.
