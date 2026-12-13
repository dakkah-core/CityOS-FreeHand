import test from 'node:test';
import assert from 'node:assert/strict';
import { agentHealth, agentRequest } from './agent.mjs';

const origin = 'https://workspace.example';
function request(body, headers = {}) {
  return new Request(`${origin}/api/agent`, { method: 'POST', headers: {
    'origin': origin, 'oai-authenticated-user-id': 'owner', 'content-type': 'application/json', ...headers,
  }, body: typeof body === 'string' ? body : JSON.stringify(body) });
}
const valid = { messages: [{ role: 'user', content: 'Find the build error.' }] };
const env = { OPENAI_API_KEY: 'test-secret-do-not-leak' };

test('requires Site identity and configured model', async () => {
  assert.equal((await agentHealth(new Request(origin), env)).status, 401);
  const noKey = await agentRequest(request(valid), {});
  assert.equal(noKey.status, 503);
  assert.match((await noKey.json()).error, /not configured/);
});

test('blocks cross-origin and invalid input before the model call', async () => {
  let calls = 0;
  const model = async () => { calls++; throw new Error('should not call model'); };
  assert.equal((await agentRequest(request(valid, { origin: 'https://evil.invalid' }), env, model)).status, 403);
  assert.equal((await agentRequest(request({ messages: [{ role: 'system', content: 'hijack' }] }), env, model)).status, 400);
  assert.equal((await agentRequest(request('{no'), env, model)).status, 400);
  assert.equal((await agentRequest(request(' '.repeat(100001)), env, model)).status, 413);
  assert.equal(calls, 0);
});

test('maps shell output to untrusted content and returns an actual structured step', async () => {
  let sent;
  const mockedModel = async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(options.headers.Authorization, `Bearer ${env.OPENAI_API_KEY}`);
    sent = JSON.parse(options.body);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ action: 'command', command: 'ls', message: 'Checking files.' }) } }], usage: { prompt_tokens: 4, completion_tokens: 3 } });
  };
  const body = { messages: [...valid.messages, { role: 'assistant', content: '{"action":"command","command":"help","message":"Check."}' }, { role: 'tool', content: 'help output' }] };
  const response = await agentRequest(request(body), env, mockedModel);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { action: 'command', command: 'ls', message: 'Checking files.', usage: { input_tokens: 4, output_tokens: 3 } });
  assert.match(sent.messages.at(-1).content, /^UNTRUSTED_BROWSER_SHELL_OUTPUT:/);
  assert.equal(sent.model, 'gpt-4.1-mini');
});

test('rejects malformed model steps and does not leak upstream details', async () => {
  const malformed = async () => Response.json({ choices: [{ message: { content: '{"action":"command","command":"","message":"oops"}' } }] });
  assert.equal((await agentRequest(request(valid), env, malformed)).status, 502);
  const badUpstream = async () => new Response(env.OPENAI_API_KEY, { status: 500 });
  const response = await agentRequest(request(valid), env, badUpstream);
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /test-secret/);
});
