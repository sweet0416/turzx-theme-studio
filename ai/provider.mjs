import {designInstructions, validateDesign} from './schema.mjs';

export const MODEL = 'anthropic/claude-opus-5-5';
const ENDPOINT = 'https://api.routemux.com/anthropic/v1/messages';
const MAX_STREAM = 4 * 1024 * 1024;

function parseReply(text) {
  const fence = /^\s*```(?:json)?\s*\n([\s\S]*?)\n?```\s*$/i.exec(text);
  const value = JSON.parse(fence ? fence[1] : text);
  return validateDesign(value.design ?? value);
}

async function readStream(body) {
  if (!body) throw new Error('Empty provider stream');
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let pending = '', answer = '', model = '', reason = '', stopped = false, received = 0;
  function event(line) {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    const item = JSON.parse(data);
    switch (item.type) {
      case 'message_start': model = item.message?.model; break;
      case 'content_block_delta':
        if (item.delta?.type === 'text_delta') {
          if (typeof item.delta.text !== 'string' || answer.length + item.delta.text.length > 110000) throw new Error('Invalid text');
          answer += item.delta.text;
        }
        break;
      case 'message_delta':
        if (item.delta?.stop_reason) reason = item.delta.stop_reason;
        break;
      case 'message_stop': stopped = true; break;
      case 'error': throw new Error('Provider stream error');
    }
  }

  for await (const chunk of body) {
    received += chunk.byteLength;
    if (received > MAX_STREAM) throw new Error('Stream too large');
    pending += decoder.decode(chunk, {stream:true});
    let newline;
    while ((newline = pending.indexOf('\n')) !== -1) {
      event(pending.slice(0, newline));
      pending = pending.slice(newline + 1);
    }
    if (stopped) break;
  }
  if (!stopped) event(pending + decoder.decode());
  if (!stopped || reason !== 'end_turn' || ![MODEL,'claude-opus-5-5'].includes(model)) throw new Error('Incomplete design');
  return {design:parseReply(answer), model};
}

export async function requestDesign(idea, key, fetchImpl, signal) {
  const response = await fetchImpl(ENDPOINT, {
    method:'POST', redirect:'error', signal,
    headers:{
      'Content-Type':'application/json', 'Accept':'text/event-stream',
      'x-api-key':key, 'anthropic-version':'2023-06-01'
    },
    body:JSON.stringify({
      model:MODEL, max_tokens:12000, stream:true, thinking:{type:'adaptive'},
      output_config:{effort:'low'}, system:designInstructions,
      messages:[{role:'user',content:idea}]
    })
  });
  if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) {
    await response.body?.cancel();
    throw new Error('Invalid provider response');
  }
  return readStream(response.body);
}
