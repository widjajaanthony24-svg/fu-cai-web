// Server-side Groq proxy. The API key stays on the server (env var) and is
// never sent to the browser, which avoids exposing it and avoids CORS issues
// that happen when calling Groq directly from client-side JS.
async function askGroq(userPrompt, systemPrompt) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    const err = new Error('GROQ_API_KEY belum diatur di environment variable server.');
    err.code = 'NO_KEY';
    throw err;
  }
  const model = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';

  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: systemPrompt || 'Kamu adalah konsultan bisnis F&B UMKM Indonesia. Jawab singkat, praktis, dalam Bahasa Indonesia, maksimal 200 kata, format poin-poin.' },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.5,
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    const err = new Error(`Groq API error ${res.status}: ${text.slice(0, 300)}`);
    err.code = 'GROQ_HTTP_ERROR';
    throw err;
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '(tidak ada balasan dari model)';
}

module.exports = { askGroq };
