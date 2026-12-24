import { ExamData, SubjectConfig } from "../types";

export interface ExamExtractionInput {
  rawText?: string;
  pdfBase64?: string;
}

const REQUEST_TIMEOUT_MS = 65_000;

export const processExamContent = async (
  input: ExamExtractionInput,
  config: SubjectConfig
): Promise<ExamData[]> => {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch("/api/extract-exam", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        rawText: input.rawText,
        pdfBase64: input.pdfBase64,
        config,
      }),
      signal: controller.signal,
    });

    let payload: { data?: ExamData[]; error?: string } | null = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      throw new Error(
        payload?.error || "Không thể cấu trúc hóa dữ liệu. Vui lòng kiểm tra định dạng PDF."
      );
    }

    if (!payload || !Array.isArray(payload.data)) {
      throw new Error("Không thể cấu trúc hóa dữ liệu. Vui lòng kiểm tra định dạng PDF.");
    }

    return payload.data;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("Quá thời gian xử lý file PDF. Vui lòng thử lại.");
    }
    throw error;
  } finally {
    window.clearTimeout(timeoutId);
  }
};

export const processExamText = async (
  rawText: string,
  config: SubjectConfig
): Promise<ExamData[]> => processExamContent({ rawText }, config);
