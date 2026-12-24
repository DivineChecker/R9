// Only these fixed destinations may use the hosted relay. Other endpoints connect directly.
export const providers = {
  rev9: { name: 'Rev9', base: 'https://api.rev9.top/v1', format: 'auto' },
  openai: { name: 'OpenAI', base: 'https://api.openai.com/v1', format: 'openai' },
  anthropic: { name: 'Anthropic', base: 'https://api.anthropic.com/v1', format: 'anthropic' },
  openrouter: { name: 'OpenRouter', base: 'https://openrouter.ai/api/v1', format: 'openai' },
  gemini: { name: 'Google Gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai', format: 'openai' },
  deepseek: { name: 'DeepSeek', base: 'https://api.deepseek.com/v1', format: 'openai' },
  groq: { name: 'Groq', base: 'https://api.groq.com/openai/v1', format: 'openai' },
  mistral: { name: 'Mistral', base: 'https://api.mistral.ai/v1', format: 'openai' },
  xai: { name: 'xAI', base: 'https://api.x.ai/v1', format: 'openai' },
  together: { name: 'Together AI', base: 'https://api.together.xyz/v1', format: 'openai' },
}
export function authHeaders(key, anthropic) {
  return anthropic
    ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
    : { Authorization: 'Bearer ' + key }
}
