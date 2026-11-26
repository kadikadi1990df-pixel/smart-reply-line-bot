require("dotenv").config();
const express = require("express");
const crypto = require("crypto");
const { GoogleGenAI } = require("@google/genai");

const app = express();

const PORT = process.env.PORT || 3000;
const CHANNEL_SECRET = process.env.LINE_CHANNEL_SECRET;
const CHANNEL_ACCESS_TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });

app.use(
  "/webhook",
  express.raw({ type: "application/json" })
);

function verifySignature(rawBodyBuffer, signature) {
  if (!CHANNEL_SECRET || !signature) return false;
  const hash = crypto
    .createHmac("sha256", CHANNEL_SECRET)
    .update(rawBodyBuffer)
    .digest("base64");

  const hashBuf = Buffer.from(hash);
  const sigBuf = Buffer.from(signature);
  if (hashBuf.length !== sigBuf.length) return false;
  return crypto.timingSafeEqual(hashBuf, sigBuf);
}

async function replyToLine(replyToken, text) {
  const safeText = (text || "لم أتمكن من توليد رد حالياً.").slice(0, 4900);

  const response = await fetch("https://api.line.me/v2/bot/message/reply", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${CHANNEL_ACCESS_TOKEN}`,
    },
    body: JSON.stringify({
      replyToken,
      messages: [
        {
          type: "text",
          text: safeText,
        },
      ],
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    console.error("LINE reply error:", response.status, errText);
  }
}

async function downloadLineAudio(messageId) {
  const url = `https://api-data.line.me/v2/bot/message/${messageId}/content`;
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${CHANNEL_ACCESS_TOKEN}`,
    },
  });

  if (!response.ok) {
    throw new Error(`Failed to download audio: ${response.status}`);
  }

  const contentType = response.headers.get("content-type") || "audio/m4a";
  const arrayBuffer = await response.arrayBuffer();
  const base64Data = Buffer.from(arrayBuffer).toString("base64");

  return { base64Data, mimeType: contentType };
}

async function handleTextMessage(userText) {
  const result = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: userText,
    config: {
      systemInstruction:
        "أنت مساعد ذكي مفيد ومختصر. أجب بنفس لغة المستخدم بوضوح واحترافية.",
    },
  });

  return result.text;
}

async function handleAudioMessage(messageId) {
  const { base64Data, mimeType } = await downloadLineAudio(messageId);

  const result = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: [
      {
        inlineData: {
          data: base64Data,
          mimeType,
        },
      },
      "استمع إلى هذه الرسالة الصوتية وأجب عليها مباشرة بوضوح وبنفس لغة المتحدث.",
    ],
  });

  return result.text;
}

app.post("/webhook", async (req, res) => {
  try {
    const signature = req.get("x-line-signature");
    const rawBody = req.body;

    if (!verifySignature(rawBody, signature)) {
      return res.status(401).send("Invalid signature");
    }

    const payload = JSON.parse(rawBody.toString("utf8"));
    const events = payload.events || [];

    await Promise.all(
      events.map(async (event) => {
        if (event.type !== "message" || !event.replyToken) return;

        if (event.message.type === "text") {
          const replyText = await handleTextMessage(event.message.text);
          await replyToLine(event.replyToken, replyText);
        } else if (event.message.type === "audio") {
          const replyText = await handleAudioMessage(event.message.id);
          await replyToLine(event.replyToken, replyText);
        } else {
          await replyToLine(
            event.replyToken,
            "أدعم حالياً الرسائل النصية والصوتية فقط."
          );
        }
      })
    );

    return res.status(200).send("OK");
  } catch (error) {
    console.error("Webhook error:", error);
    return res.status(500).send("Internal Server Error");
  }
});

app.get("/", (req, res) => {
  res.send("Smart Reply Bot Webhook is running!");
});

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
