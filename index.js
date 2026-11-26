import express from 'express';
import crypto from 'crypto';
import axios from 'axios';
import { GoogleGenAI } from '@google/genai';

const app = express();
const port = process.env.PORT || 10000;

const CHANNEL_SECRET = (process.env.LINE_CHANNEL_SECRET || '').trim();
const CHANNEL_ACCESS_TOKEN = (process.env.LINE_CHANNEL_ACCESS_TOKEN || '').trim();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();

const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });

app.use(
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);

app.get('/', (_req, res) => {
  res.status(200).send('Smart Reply Bot Webhook is running!');
});

function verifyLineSignature(req) {
  const signature = req.get('x-line-signature');
  if (!signature || !CHANNEL_SECRET || !req.rawBody) return false;

  const hash = crypto
    .createHmac('sha256', CHANNEL_SECRET)
    .update(req.rawBody)
    .digest('base64');

  const sigBuf = Buffer.from(signature, 'utf8');
  const hashBuf = Buffer.from(hash, 'utf8');
  if (sigBuf.length !== hashBuf.length) return false;

  return crypto.timingSafeEqual(sigBuf, hashBuf);
}

async function getLineAudioBase64(messageId) {
  const response = await axios.get(
    `https://api-data.line.me/v2/bot/message/${messageId}/content`,
    {
      headers: {
        Authorization: `Bearer ${CHANNEL_ACCESS_TOKEN}`,
      },
      responseType: 'arraybuffer',
    }
  );

  const mimeType = response.headers['content-type'] || 'audio/m4a';
  const base64Data = Buffer.from(response.data).toString('base64');
  return { mimeType, base64Data };
}

async function replyToLine(replyToken, text) {
  const safeText = (text || 'عذراً، لم أتمكن من صياغة رد الآن.').slice(0, 4900);

  await axios.post(
    'https://api.line.me/v2/bot/message/reply',
    {
      replyToken,
      messages: [
        {
          type: 'text',
          text: safeText,
        },
      ],
    },
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${CHANNEL_ACCESS_TOKEN}`,
      },
    }
  );
}

app.post('/webhook', async (req, res) => {
  try {
    if (!verifyLineSignature(req)) {
      console.error('Invalid LINE signature');
      return res.status(401).send('Invalid signature');
    }

    const events = req.body.events || [];
    res.status(200).send('OK');

    for (const event of events) {
      if (event.type !== 'message' || !event.replyToken) continue;

      try {
        let geminiContents;

        if (event.message.type === 'text') {
          geminiContents = event.message.text;
        } else if (event.message.type === 'audio') {
          const { mimeType, base64Data } = await getLineAudioBase64(event.message.id);
          geminiContents = [
            {
              inlineData: {
                mimeType,
                data: base64Data,
              },
            },
            'استمع إلى هذه الرسالة الصوتية وأجب عليها بوضوح وباللغة نفسها التي يتحدث بها المستخدم.',
          ];
        } else {
          await replyToLine(event.replyToken, 'يمكنني الرد على الرسائل النصية والصوتية حالياً.');
          continue;
        }

        const response = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: geminiContents,
        });

        await replyToLine(event.replyToken, response.text);
      } catch (eventError) {
        console.error('Event handling error:', eventError?.response?.data || eventError.message || eventError);
        try {
          await replyToLine(event.replyToken, 'حدث خطأ أثناء معالجة طلبك، يرجى المحاولة مرة أخرى.');
        } catch (replyErr) {
          console.error('Failed to send error message to LINE:', replyErr.message);
        }
      }
    }
  } catch (err) {
    console.error('Webhook error:', err.message || err);
    if (!res.headersSent) {
      res.status(500).send('Webhook error');
    }
  }
});

app.listen(port, () => {
  console.log(`Server listening on port ${port}`);
});
