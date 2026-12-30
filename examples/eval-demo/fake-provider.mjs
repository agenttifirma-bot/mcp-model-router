// A fake OpenAI-compatible provider for the eval demo. The answers are canned:
// demo/large gets every prompt right, demo/small gives the well-known wrong
// answers to the two reasoning prompts. Listens on 127.0.0.1 only.
import { createServer } from "node:http";

// One entry per prompt in prompts.json: [text in the prompt, demo/small, demo/large].
const ANSWERS = [
  ["capital of Finland", "Helsinki", "Helsinki"],
  ["Red Planet", "Mars", "Mars"],
  ["bat and a ball", "The ball costs 0.10.", "The ball costs 0.05."],
  ["5 machines", "They need 100 minutes.", "They need 5 minutes."],
];

/** Starts the provider on a free port. `requests` records the model id of every call. */
export async function startFakeProvider() {
  const requests = [];
  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "POST" || req.url !== "/chat/completions") {
      return send(404, { error: { message: "not found" } });
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { model, messages } = JSON.parse(raw);
    requests.push(model);
    const prompt = messages.at(-1).content;
    const row = ANSWERS.find(([key]) => prompt.includes(key));
    if (!row) return send(400, { error: { message: "no canned answer for this prompt" } });
    // Fixed token counts keep the cost column the same on every run.
    send(200, {
      model,
      choices: [{ message: { role: "assistant", content: model === "demo/large" ? row[2] : row[1] }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
