import type { Content } from '@google/genai';

export interface ParsedPreviewAiPayload {
  ok: true;
  contents: Content[] | string;
  systemInstruction: string;
  userPrompt: string;
  reasoning: 'fast' | 'deep';
}

export interface PreviewAiPayloadError {
  ok: false;
  error: string;
}

const DEFAULT_PREVIEW_AI_INSTRUCTION =
  'You are an intelligent, helpful, student-friendly AI assistant embedded inside a web application built in Hafiz Code Editor. Give clear, accurate, step-by-step explanations and helpful answers.';

export function extractAiPromptPayload(
  rawBody: unknown
): ParsedPreviewAiPayload | PreviewAiPayloadError {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { ok: false, error: 'Request body must be a JSON object with a prompt or messages.' };
  }

  const body = rawBody as Record<string, unknown>;

  const directCandidates = [
    body.prompt,
    body.question,
    body.message,
    body.query,
    body.input,
    body.text,
    body.homeworkQuestion,
    body.topic,
  ];
  let directPrompt = '';
  for (const val of directCandidates) {
    if (typeof val === 'string' && val.trim()) {
      directPrompt = val.trim();
      break;
    }
  }

  const rawSystem = [body.systemInstruction, body.system, body.instructions]
    .find((v): v is string => typeof v === 'string' && v.trim().length > 0);
  const subjectHint =
    typeof body.subject === 'string' && body.subject.trim()
      ? `Subject focus: ${body.subject.trim()}.`
      : '';
  const contextHint =
    typeof body.context === 'string' && body.context.trim()
      ? `Additional context:\n${body.context.trim().slice(0, 6000)}`
      : '';

  const systemInstruction = [rawSystem?.trim() || DEFAULT_PREVIEW_AI_INSTRUCTION, subjectHint, contextHint]
    .filter(Boolean)
    .join('\n\n');

  const rawMessages = Array.isArray(body.messages)
    ? body.messages
    : Array.isArray(body.history)
      ? body.history
      : null;

  const contents: Content[] = [];
  if (rawMessages) {
    for (const item of rawMessages.slice(-20)) {
      if (!item || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      const role = m.role === 'assistant' || m.role === 'model' ? 'model' : 'user';
      let msgText = '';
      if (typeof m.content === 'string') msgText = m.content;
      else if (typeof m.text === 'string') msgText = m.text;
      else if (typeof m.message === 'string') msgText = m.message;
      else if (Array.isArray(m.parts)) {
        msgText = m.parts
          .map((p) =>
            p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string'
              ? (p as { text: string }).text
              : ''
          )
          .filter(Boolean)
          .join('\n');
      }
      if (msgText.trim()) {
        contents.push({
          role,
          parts: [{ text: msgText.trim() }],
        });
      }
    }
  }

  if (directPrompt) {
    const last = contents[contents.length - 1];
    const lastText = last?.parts?.[0] && 'text' in last.parts[0] ? last.parts[0].text : '';
    if (!last || last.role !== 'user' || lastText !== directPrompt) {
      contents.push({
        role: 'user',
        parts: [{ text: directPrompt }],
      });
    }
  } else if (contents.length > 0) {
    const lastUser = [...contents].reverse().find((c) => c.role === 'user');
    const txt = lastUser?.parts?.[0] && 'text' in lastUser.parts[0] ? lastUser.parts[0].text : '';
    directPrompt = txt || '';
  }

  if (contents.length === 0 && typeof body.contents === 'string' && body.contents.trim()) {
    directPrompt = body.contents.trim();
    contents.push({ role: 'user', parts: [{ text: directPrompt }] });
  }

  if (contents.length === 0 || !directPrompt) {
    return {
      ok: false,
      error: 'Please enter a non-empty prompt or question before asking the AI.',
    };
  }

  const reasoning = body.reasoning === 'deep' ? 'deep' : 'fast';

  return {
    ok: true,
    contents,
    systemInstruction,
    userPrompt: directPrompt,
    reasoning,
  };
}

export function formatPreviewAiResponse(answerText: string, modelLabel: string) {
  const cleanText = answerText.trim();
  return {
    ok: true,
    reply: cleanText,
    answer: cleanText,
    response: cleanText,
    text: cleanText,
    message: cleanText,
    content: cleanText,
    model: modelLabel,
    choices: [
      {
        message: {
          role: 'assistant',
          content: cleanText,
        },
      },
    ],
  };
}
