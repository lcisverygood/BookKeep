/**
 * 语音记账模块
 * 流程：按住说话 → MediaRecorder 录音 → 上传云函数转文字 → 本地规则解析 →
 *       规则置信度低时走云函数 AI 兜底 → 生成草稿交给 app.js 确认
 *
 * 说明：语音转文字用的是本项目的 CloudBase HTTP 云函数（/api/speech-to-text），
 * 需在云函数环境变量里配置腾讯云语音识别的 SecretId/SecretKey/AppID。
 * 未配置时会返回明确错误，前端降级为"手动输入一句话"，解析逻辑照常可用。
 */
import { parseVoiceText, isReliable } from './voice-parse.js';
import { getApiConfig } from './api.js';

let recorder = null;
let chunks = [];
let streamRef = null;

function pickMimeType() {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  for (const m of candidates) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) return m;
  }
  return '';
}

/** 是否具备录音能力（安卓 APK / 支持 MediaRecorder 的浏览器） */
export function canRecord() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
}

/** 开始录音 */
export async function startRecord() {
  if (!canRecord()) throw new Error('当前设备不支持录音');
  stopRecord();
  const mime = pickMimeType();
  streamRef = await navigator.mediaDevices.getUserMedia({ audio: true });
  chunks = [];
  recorder = new MediaRecorder(streamRef, mime ? { mimeType: mime } : undefined);
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  recorder.start(200);
}

/** 停止录音，返回 { blob, mime } */
export function stopRecord() {
  return new Promise((resolve) => {
    if (!recorder || recorder.state === 'inactive') {
      stopStream();
      return resolve(null);
    }
    recorder.onstop = () => {
      stopStream();
      const mime = recorder.mimeType || 'audio/webm';
      const blob = new Blob(chunks, { type: mime });
      const result = blob.size ? { blob, mime } : null;
      recorder = null;
      chunks = [];
      resolve(result);
    };
    recorder.stop();
  });
}

function stopStream() {
  try { streamRef && streamRef.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
  streamRef = null;
}

/**
 * 把浏览器录的 webm/opus（或 mp4）解码并重采样成 16kHz 单声道 WAV。
 * 腾讯云一句话识别不支持 webm 容器，只认 wav/mp3/m4a/ogg-opus 等，
 * 因此在前端用 Web Audio API 转码，零依赖、纯本地完成。
 */
async function toWavAudio(blob, mime) {
  if (/wav/i.test(mime || '')) return { blob, mime: 'audio/wav' };
  const AC = window.AudioContext || window.webkitAudioContext;
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!AC || !Offline) return null; // 不支持转码，交给服务端按原 mime 尽力处理

  const arrayBuffer = await blob.arrayBuffer();
  let ctx;
  try {
    ctx = new AC();
    // decodeAudioData 会转移 buffer 所有权，每次都传一份新的拷贝
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const rate = 16000;
    const frames = Math.max(1, Math.ceil(decoded.duration * rate));
    const offline = new Offline(1, frames, rate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start();
    const rendered = await offline.startRendering();
    const pcm = rendered.getChannelData(0);

    const out = new ArrayBuffer(44 + pcm.length * 2);
    const view = new DataView(out);
    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + pcm.length * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);   // PCM chunk 长度
    view.setUint16(20, 1, true);    // PCM 格式
    view.setUint16(22, 1, true);    // 单声道
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);    // block align
    view.setUint16(34, 16, true);   // 位深
    writeStr(36, 'data');
    view.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) {
      const s = Math.max(-1, Math.min(1, pcm[i]));
      view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return { blob: new Blob([out], { type: 'audio/wav' }), mime: 'audio/wav' };
  } catch (e) {
    return null;
  } finally {
    try { ctx && ctx.close(); } catch { /* ignore */ }
  }
}

/** ArrayBuffer → base64 */
function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const size = 0x8000;
  for (let i = 0; i < bytes.length; i += size) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + size));
  }
  return btoa(binary);
}

/** 调用云函数把音频转成文字 */
async function speechToText({ blob, mime }) {
  const cfg = getApiConfig();
  // 录音容器先转成腾讯云支持的 16k wav；失败则按原样上传让服务端尽力处理
  const converted = await toWavAudio(blob, mime);
  const audio = converted || { blob, mime };
  const buffer = await audio.blob.arrayBuffer();
  const payload = {
    mime: audio.mime,
    audio: toBase64(buffer),
    // 常见记账短句优先用中文通用引擎
  };
  const res = await fetch(cfg.base + '/api/speech-to-text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Family-Code': cfg.code },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || '语音识别失败，请检查网络');
  return String(data.text || '').trim();
}

/** AI 兜底：云函数解析一段文字成结构化草稿 */
async function aiParse(text, cats) {
  const cfg = getApiConfig();
  const res = await fetch(cfg.base + '/api/parse-text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Family-Code': cfg.code },
    body: JSON.stringify({ text, expenseCats: cats.expense, incomeCats: cats.income }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) return null;
  return data.result || null;
}

/**
 * 把一句话解析成草稿。
 * @param {string} text 识别出的文字
 * @param {{expense:string[], income:string[]}} cats 当前分类清单
 * @param {boolean} allowAI 置信度低时是否允许调用 AI（默认 true）
 */
export async function parseToDraft(text, cats, allowAI = true) {
  const local = parseVoiceText(text);
  if (isReliable(local)) return { ...local, source: 'rule' };

  if (allowAI) {
    const ai = await aiParse(text, cats).catch(() => null);
    if (ai && ai.amountCents > 0) {
      return {
        kind: ai.kind === 'income' ? 'income' : 'expense',
        category: ai.category || '其他',
        amountCents: Math.round(Number(ai.amountCents) || 0),
        note: String(ai.note || '').slice(0, 60),
        occurredAt: /^\d{4}-\d{2}-\d{2}$/.test(ai.occurredAt) ? ai.occurredAt : local.occurredAt,
        confidence: 0.9,
        matched: '',
        raw: text,
        source: 'ai',
      };
    }
  }
  return { ...local, source: 'rule' };
}

/**
 * 录音并生成草稿（一步到位）。
 * 若云端语音识别未配置，会抛出带明确信息的错误，由调用方降级为手动输入。
 */
export async function recordToDraft(cats) {
  const audio = await stopRecord();
  if (!audio) throw new Error('没有录到声音');
  const text = await speechToText(audio);
  if (!text) throw new Error('没听清，请再说一遍');
  return await parseToDraft(text, cats);
}
