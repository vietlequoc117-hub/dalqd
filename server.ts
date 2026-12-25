import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';

dotenv.config();
dotenv.config({ path: '.env.local' });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface SubjectConfigInput {
  id: string;
  name: string;
  p1Count: number;
  p2Count: number;
  p3Count: number;
}

interface Part2Subparts {
  a: string;
  b: string;
  c: string;
  d: string;
}

interface RawGeminiExamItem {
  examCode: string;
  part1: string[];
  part2Subparts?: Part2Subparts[];
  part3: string[];
}

interface ExamData {
  examCode: string;
  part1: string[];
  part2: string[];
  part3: string[];
}

const MAX_RAW_TEXT_LENGTH = 500_000;
const MAX_PDF_BASE64_LENGTH = 14_500_000; // ~10.5MB PDF binary
const MAX_QUESTIONS_PER_PART = 200;

let cachedApiKey: string | undefined;
let cachedAiClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'PLACEHOLDER_API_KEY') {
    const err = new Error(
      'Chưa cấu hình khóa API Gemini trên máy chủ. Vui lòng kiểm tra trong mục Settings > Secrets.'
    ) as Error & { status?: number };
    err.status = 500;
    throw err;
  }

  if (!cachedAiClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 60_000,
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }

  return cachedAiClient;
}

function isValidCount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_QUESTIONS_PER_PART
  );
}

function validateConfig(input: unknown): SubjectConfigInput | null {
  if (!input || typeof input !== 'object') return null;
  const candidate = input as Record<string, unknown>;
  if (
    typeof candidate.id !== 'string' ||
    candidate.id.trim().length === 0 ||
    candidate.id.length > 50 ||
    typeof candidate.name !== 'string' ||
    candidate.name.trim().length === 0 ||
    candidate.name.length > 100 ||
    !isValidCount(candidate.p1Count) ||
    !isValidCount(candidate.p2Count) ||
    !isValidCount(candidate.p3Count)
  ) {
    return null;
  }

  return {
    id: candidate.id.trim(),
    name: candidate.name.trim(),
    p1Count: candidate.p1Count,
    p2Count: candidate.p2Count,
    p3Count: candidate.p3Count,
  };
}

function isValidBase64(value: string): boolean {
  return /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function isRetryableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = (error as { status?: number; code?: number }).status ??
    (error as { status?: number; code?: number }).code;
  if (typeof status === 'number') {
    return status === 429 || (status >= 500 && status < 600);
  }
  const message = error instanceof Error ? error.message : '';
  return /ECONNRESET|ETIMEDOUT|fetch failed|UNAVAILABLE|INTERNAL/i.test(message);
}

async function callWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < maxRetries && isRetryableError(error)) {
        const delayMs = 800 * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

function formatGeminiError(error: unknown): { status: number; message: string } {
  const errObj = (error && typeof error === 'object' ? error : {}) as {
    status?: number;
    code?: number;
    message?: string;
  };
  const status = typeof errObj.status === 'number' ? errObj.status : 500;
  const rawMessage = typeof errObj.message === 'string' ? errObj.message : '';

  if (status === 400 && /API_KEY_INVALID|API key/i.test(rawMessage)) {
    return {
      status: 400,
      message: 'Khóa API Gemini không hợp lệ. Vui lòng kiểm tra trong mục Settings > Secrets.',
    };
  }
  if (status === 403 || /PERMISSION_DENIED/i.test(rawMessage)) {
    return {
      status: 403,
      message: 'Khóa API Gemini không có quyền truy cập. Vui lòng kiểm tra trong mục Settings > Secrets.',
    };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED/i.test(rawMessage)) {
    return {
      status: 429,
      message: 'Hệ thống đang quá tải hoặc vượt giới hạn lượt gọi Gemini API. Vui lòng thử lại sau.',
    };
  }
  if (/timeout|aborted|ETIMEDOUT/i.test(rawMessage)) {
    return {
      status: 504,
      message: 'Quá thời gian xử lý file PDF. Vui lòng thử lại.',
    };
  }
  if (status >= 400 && status < 600 && rawMessage) {
    return { status, message: rawMessage };
  }
  return {
    status: 500,
    message: 'Không thể xử lý dữ liệu đáp án từ máy chủ. Vui lòng thử lại.',
  };
}

function normalizeTF(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (/^[DĐÐdđð]/.test(trimmed)) return 'D';
  if (/^[Ss]/.test(trimmed)) return 'S';
  return trimmed.toUpperCase();
}

function normalizePart1Answer(value: unknown): string {
  if (typeof value !== 'string') return '';
  const match = value.trim().toUpperCase().match(/[ABCD]$/);
  return match ? match[0] : value.trim().toUpperCase();
}

function buildExtractionPrompt(config: SubjectConfigInput): string {
  const lines = [
    `Extract all Vietnamese exam answer keys (Mã đề) for subject "${config.name}".`,
    `Note: Table cells may be pre-tagged as [examCode]=value or [Mã đề XXXX] / [Câu N]=value—always strictly follow those tags when present.`,
    `Return a JSON array ordered by examCode as found in the document.`,
    `1. part1: exactly ${config.p1Count} answers, each ONLY a single uppercase letter "A", "B", "C", or "D" (never include question numbers).`,
    config.p2Count > 0
      ? `2. part2Subparts: exactly ${config.p2Count} objects in question order (1..${config.p2Count}), each with { a, b, c, d }. Use "D" for Đ/D (True) and "S" for S (False).
   - If the table has rows 1a), 1b), 1c), 1d) under exam-code columns: map 1a)->a, 1b)->b, 1c)->c, 1d)->d for each exam code.
   - If the table is per-exam-code (e.g. heading "Mã đề 0101", header columns "Câu | 1 | 2 | 3 | 4", and rows "a)", "b)", "c)", "d)"): read VERTICALLY down column 1 for Question 1's {a,b,c,d}, column 2 for Question 2's {a,b,c,d}, etc. NEVER read horizontally across row a) as Question 1!`
      : `2. part2Subparts: empty array [].`,
    config.p3Count > 0
      ? `3. part3: exactly ${config.p3Count} short-answer values. Preserve exact numbers including minus signs and decimals (e.g., "-1.5", "0,25", "12").`
      : `3. part3: empty array [].`,
  ];
  return lines.join('\n');
}

async function extractExamData(
  params: { rawText?: string; pdfBase64?: string },
  config: SubjectConfigInput
): Promise<ExamData[]> {
  const ai = getAiClient();
  const instructions = buildExtractionPrompt(config);
  const isPdfDoc = Boolean(params.pdfBase64);

  const input = params.pdfBase64
    ? [
        {
          type: 'document' as const,
          mime_type: 'application/pdf',
          data: params.pdfBase64,
        },
        {
          type: 'text' as const,
          text: instructions,
        },
      ]
    : `${instructions}\n\nDocument text:\n${params.rawText}`;

  const interaction = await callWithRetry(() =>
    ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      system_instruction:
        'You are a fast, exact Vietnamese exam answer-key table extractor. Double-check every row and column alignment—especially Part II sub-parts a, b, c, d (Đ=D, S=S). Output only the requested JSON.',
      input,
      generation_config: {
        thinking_level: isPdfDoc ? 'medium' : 'low',
      },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              examCode: { type: 'string' },
              part1: { type: 'array', items: { type: 'string' } },
              part2Subparts: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    a: { type: 'string' },
                    b: { type: 'string' },
                    c: { type: 'string' },
                    d: { type: 'string' },
                  },
                  required: ['a', 'b', 'c', 'd'],
                },
              },
              part3: { type: 'array', items: { type: 'string' } },
            },
            required: ['examCode', 'part1', 'part2Subparts', 'part3'],
          },
        },
      },
    })
  );

  const outputText = interaction.output_text?.trim();
  if (!outputText) {
    const err = new Error('Không thể cấu trúc hóa dữ liệu. Vui lòng kiểm tra định dạng PDF.') as Error & {
      status?: number;
    };
    err.status = 502;
    throw err;
  }

  try {
    const parsed = JSON.parse(outputText) as RawGeminiExamItem[];
    if (!Array.isArray(parsed)) {
      throw new Error('Unexpected response format');
    }

    return parsed.map((item) => ({
      examCode: String(item.examCode ?? '').trim(),
      part1: Array.isArray(item.part1) ? item.part1.map(normalizePart1Answer) : [],
      part2: Array.isArray(item.part2Subparts)
        ? item.part2Subparts.map(
            (sub) =>
              `${normalizeTF(sub?.a)}${normalizeTF(sub?.b)}${normalizeTF(sub?.c)}${normalizeTF(sub?.d)}`
          )
        : [],
      part3: Array.isArray(item.part3)
        ? item.part3.map((val) => String(val ?? '').trim())
        : [],
    }));
  } catch {
    const err = new Error('Không thể cấu trúc hóa dữ liệu. Vui lòng kiểm tra định dạng PDF.') as Error & {
      status?: number;
    };
    err.status = 502;
    throw err;
  }
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;
  const isProduction = process.env.NODE_ENV === 'production';

  app.use(express.json({ limit: '16mb' }));

  app.post('/api/extract-exam', async (req: Request, res: Response) => {
    const { rawText, pdfBase64, config } = (req.body ?? {}) as {
      rawText?: unknown;
      pdfBase64?: unknown;
      config?: unknown;
    };

    const hasRawText =
      typeof rawText === 'string' &&
      rawText.trim().length > 0 &&
      rawText.length <= MAX_RAW_TEXT_LENGTH;

    const hasPdfBase64 =
      typeof pdfBase64 === 'string' &&
      pdfBase64.length > 0 &&
      pdfBase64.length <= MAX_PDF_BASE64_LENGTH &&
      isValidBase64(pdfBase64);

    if (!hasRawText && !hasPdfBase64) {
      res.status(400).json({
        error: 'Nội dung file PDF không hợp lệ hoặc vượt quá giới hạn cho phép.',
      });
      return;
    }

    const validConfig = validateConfig(config);
    if (!validConfig) {
      res.status(400).json({
        error: 'Cấu hình môn học không hợp lệ.',
      });
      return;
    }

    try {
      const data = await extractExamData(
        hasPdfBase64
          ? { pdfBase64: pdfBase64 as string }
          : { rawText: rawText as string },
        validConfig
      );
      res.json({ data });
    } catch (error) {
      console.error('Server Gemini extraction error:', error);
      const { status, message } = formatGeminiError(error);
      res.status(status).json({ error: message });
    }
  });

  if (isProduction) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
