import * as pdfjsLib from 'pdfjs-dist';
import { ExamData, SubjectConfig } from '../types';
import {
  buildColumnAlignedText,
  PdfPageTokens,
  PdfTextToken,
  tryParseExamTablesDeterministically,
} from './pdfTableParser';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

export interface ExtractedPdfContent {
  rawText: string;
  deterministicResult: ExamData[] | null;
  pdfBase64?: string;
  isScanned: boolean;
  pageCount: number;
}

interface TextItemLike {
  str?: string;
  transform?: number[];
  width?: number;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

export const extractPdfContent = async (
  file: File,
  config?: SubjectConfig
): Promise<ExtractedPdfContent> => {
  const arrayBuffer = await file.arrayBuffer();

  try {
    const loadingTask = pdfjsLib.getDocument({
      data: arrayBuffer.slice(0),
    });

    const pdf = await loadingTask.promise;
    const pageIndices = Array.from({ length: pdf.numPages }, (_, idx) => idx + 1);

    const pages: PdfPageTokens[] = await Promise.all(
      pageIndices.map(async (pageNum) => {
        const page = await pdf.getPage(pageNum);
        const textContent = await page.getTextContent();
        const tokens: PdfTextToken[] = (textContent.items as TextItemLike[])
          .filter((item) => typeof item.str === 'string' && item.str.trim().length > 0)
          .map((item) => ({
            str: item.str!.trim(),
            x: item.transform ? item.transform[4] : 0,
            y: item.transform ? item.transform[5] : 0,
            width: typeof item.width === 'number' ? item.width : 0,
          }));

        return { pageNum, tokens };
      })
    );

    const alignedText = buildColumnAlignedText(pages);
    const meaningfulChars = alignedText
      .replace(/---\s*Trang\s*\d+\s*---/g, '')
      .replace(/\s+/g, '').length;

    if (meaningfulChars < 30) {
      if (arrayBuffer.byteLength > 10 * 1024 * 1024) {
        throw new Error('File PDF dạng ảnh quá lớn (> 10MB). Vui lòng nén nhỏ hơn trước khi tải lên.');
      }
      return {
        rawText: '',
        deterministicResult: null,
        pdfBase64: arrayBufferToBase64(arrayBuffer),
        isScanned: true,
        pageCount: pdf.numPages,
      };
    }

    const deterministicResult = config
      ? tryParseExamTablesDeterministically(pages, config)
      : null;

    return {
      rawText: alignedText,
      deterministicResult,
      isScanned: false,
      pageCount: pdf.numPages,
    };
  } catch (error) {
    console.error('PDF Extraction Error:', error);
    if (error instanceof Error && error.message.includes('PDF dạng ảnh')) {
      throw error;
    }
    if (error instanceof Error && (error.message.includes('worker') || error.message.includes('module'))) {
      throw new Error('Lỗi khởi tạo bộ xử lý PDF. Vui lòng thử lại hoặc tải lại trang.');
    }
    throw new Error('Không thể trích xuất dữ liệu từ file PDF. Vui lòng đảm bảo file không bị lỗi hoặc có mật khẩu bảo vệ.');
  }
};

export const extractTextFromPdf = async (file: File): Promise<string> => {
  const content = await extractPdfContent(file);
  return content.rawText;
};
