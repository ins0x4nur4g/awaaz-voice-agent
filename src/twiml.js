// TwiML for the Awaaz voice agent.

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function awaazTwiml({ wssUrl }) {
  if (!wssUrl || !wssUrl.startsWith("wss://")) {
    throw new Error("wssUrl must start with wss://");
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay
      url="${esc(wssUrl)}"
      welcomeGreeting="Namaste! Main Awaaz hoon. Bataiye, kya jaanna chahte hain?"
      welcomeGreetingInterruptible="any"
      interruptible="any"
      interruptSensitivity="medium"
      turnDetection="true"
      eotThreshold="0.8"
      speechTimeout="auto"
      dtmfDetection="true"
      ttsProvider="Google"
      transcriptionProvider="Google">
      <Language code="hi-IN" transcriptionLanguage="hi-IN" ttsLanguage="hi-IN" voice="hi-IN-Chirp3-HD-Aoede" hints="Awaaz,mandi,UPI,kisaan,musam,samachar"/>
      <Language code="en-IN" transcriptionLanguage="en-IN" ttsLanguage="en-IN" voice="en-IN-Chirp3-HD-Aoede"/>
      <Language code="multi" transcriptionLanguage="multi" ttsLanguage="en-IN" voice="en-IN-Chirp3-HD-Aoede"/>
      <Parameter name="agent" value="awaaz"/>
    </ConversationRelay>
  </Connect>
</Response>`;
}
