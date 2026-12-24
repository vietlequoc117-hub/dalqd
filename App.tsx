import React, { useRef, useState } from 'react';
import {
  Upload,
  FileSpreadsheet,
  AlertCircle,
  Loader2,
  CheckCircle2,
  RefreshCw,
  Download,
  FileText,
  XCircle,
  RotateCcw,
  Eye,
  EyeOff,
} from 'lucide-react';
import { extractPdfContent } from './services/pdfService';
import { processExamContent } from './services/geminiService';
import { exportToExcel } from './services/excelService';
import { ProcessingState, SubjectConfig, FileResult } from './types';

const SUBJECT_LIST: SubjectConfig[] = [
  { id: 'Toan', name: 'Toán', p1Count: 12, p2Count: 4, p3Count: 6 },
  { id: 'Li', name: 'Vật Lí', p1Count: 18, p2Count: 4, p3Count: 6 },
  { id: 'Hoa', name: 'Hóa Học', p1Count: 18, p2Count: 4, p3Count: 6 },
  { id: 'Sinh', name: 'Sinh Học', p1Count: 18, p2Count: 4, p3Count: 6 },
  { id: 'Dia', name: 'Địa Lí', p1Count: 18, p2Count: 4, p3Count: 6 },
  { id: 'Su', name: 'Lịch Sử', p1Count: 24, p2Count: 4, p3Count: 0 },
  { id: 'Tin', name: 'Tin Học', p1Count: 24, p2Count: 4, p3Count: 0 },
  { id: 'CNNN', name: 'Công Nghệ NN', p1Count: 24, p2Count: 4, p3Count: 0 },
  { id: 'CNCN', name: 'Công Nghệ CN', p1Count: 24, p2Count: 4, p3Count: 0 },
  { id: 'KTPL', name: 'KT & Pháp Luật', p1Count: 24, p2Count: 4, p3Count: 0 },
  { id: 'Anh', name: 'Tiếng Anh', p1Count: 40, p2Count: 0, p3Count: 0 },
];

const normalizeFilename = (filename: string): string =>
  filename
    .replace(/\.[^/.]+$/, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'D')
    .toUpperCase();

const getSubjectConfig = (filename: string): SubjectConfig => {
  const normalized = normalizeFilename(filename);
  const compact = normalized.replace(/[^A-Z0-9]/g, '');
  const tokens = normalized.split(/[^A-Z0-9]+/).filter(Boolean);
  const hasToken = (pattern: RegExp) => tokens.some((t) => pattern.test(t));

  if (compact.includes('CNNN') || compact.includes('CONGNGHENN')) {
    return SUBJECT_LIST.find((s) => s.id === 'CNNN')!;
  }
  if (compact.includes('CNCN') || compact.includes('CONGNGHECN')) {
    return SUBJECT_LIST.find((s) => s.id === 'CNCN')!;
  }
  if (compact.includes('KTPL')) {
    return SUBJECT_LIST.find((s) => s.id === 'KTPL')!;
  }

  if (compact.includes('TOAN')) {
    return SUBJECT_LIST.find((s) => s.id === 'Toan')!;
  }

  if (compact.includes('HOA')) {
    return SUBJECT_LIST.find((s) => s.id === 'Hoa')!;
  }
  if (compact.includes('SINH')) {
    return SUBJECT_LIST.find((s) => s.id === 'Sinh')!;
  }
  if (compact.includes('DIA')) {
    return SUBJECT_LIST.find((s) => s.id === 'Dia')!;
  }

  if (compact.includes('LICHSU') || hasToken(/^SU\d*$/)) {
    return SUBJECT_LIST.find((s) => s.id === 'Su')!;
  }
  if (compact.includes('TIN')) {
    return SUBJECT_LIST.find((s) => s.id === 'Tin')!;
  }

  if (compact.includes('ANH') || compact.includes('ENGLISH') || hasToken(/^TA\d*$/)) {
    return SUBJECT_LIST.find((s) => s.id === 'Anh')!;
  }

  if (
    compact.includes('VATLI') ||
    compact.includes('VATLY') ||
    hasToken(/^L[IY]\d*$/) ||
    compact.includes('LI') ||
    compact.includes('LY')
  ) {
    return SUBJECT_LIST.find((s) => s.id === 'Li')!;
  }

  return { id: 'Toan', name: 'Mặc định (Toán)', p1Count: 12, p2Count: 4, p3Count: 6 };
};

const MAX_CONCURRENCY = 3;

const computeOverallProgress = (results: FileResult[]): number => {
  if (results.length === 0) return 0;
  const totalPoints = results.reduce((sum, item) => {
    if (item.status === 'success' || item.status === 'error') return sum + 100;
    if (item.status === 'processing') {
      return sum + (item.stage === 'extracting' ? 55 : 20);
    }
    return sum;
  }, 0);
  return Math.round(totalPoints / results.length);
};

const App: React.FC = () => {
  const [state, setState] = useState<ProcessingState>({
    isProcessing: false,
    progress: 0,
    results: [],
  });
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const uploadedFilesRef = useRef<File[]>([]);

  const processSingleFile = async (
    file: File,
    config: SubjectConfig,
    onStageChange: (stage: 'reading' | 'extracting') => void
  ) => {
    const startTime = performance.now();
    onStageChange('reading');
    const extracted = await extractPdfContent(file, config);

    if (extracted.deterministicResult && extracted.deterministicResult.length > 0) {
      return {
        data: extracted.deterministicResult,
        durationMs: Math.round(performance.now() - startTime),
      };
    }

    onStageChange('extracting');
    const structuredData = await processExamContent(
      extracted.isScanned
        ? { pdfBase64: extracted.pdfBase64 }
        : { rawText: extracted.rawText },
      config
    );

    return {
      data: structuredData,
      durationMs: Math.round(performance.now() - startTime),
    };
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files: File[] = Array.from(event.target.files || []);
    if (files.length === 0) return;

    uploadedFilesRef.current = files;
    setExpandedIndex(null);

    const workingResults: FileResult[] = files.map((file) => ({
      filename: file.name,
      config: getSubjectConfig(file.name),
      data: null,
      status: 'pending',
    }));

    const syncState = (isProcessing: boolean) => {
      const snapshot = workingResults.map((item) => ({ ...item }));
      setState({
        isProcessing,
        progress: isProcessing ? computeOverallProgress(snapshot) : 100,
        results: snapshot,
      });
    };

    syncState(true);

    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < files.length) {
        const currentIndex = nextIndex++;
        const file = files[currentIndex];
        const config = workingResults[currentIndex].config;

        workingResults[currentIndex] = {
          ...workingResults[currentIndex],
          status: 'processing',
          stage: 'reading',
          error: undefined,
        };
        syncState(true);

        try {
          const { data, durationMs } = await processSingleFile(file, config, (stage) => {
            workingResults[currentIndex] = {
              ...workingResults[currentIndex],
              status: 'processing',
              stage,
            };
            syncState(true);
          });

          workingResults[currentIndex] = {
            ...workingResults[currentIndex],
            status: 'success',
            stage: undefined,
            data,
            durationMs,
          };
        } catch (err: unknown) {
          workingResults[currentIndex] = {
            ...workingResults[currentIndex],
            status: 'error',
            stage: undefined,
            error: err instanceof Error ? err.message : 'Có lỗi xảy ra khi xử lý file.',
          };
        }

        syncState(true);
      }
    };

    const workerCount = Math.min(MAX_CONCURRENCY, files.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    syncState(false);
    event.target.value = '';
  };

  const retrySingleFile = async (index: number, overrideConfig?: SubjectConfig) => {
    const file = uploadedFilesRef.current[index];
    if (!file) return;

    const targetConfig = overrideConfig || state.results[index]?.config;
    if (!targetConfig) return;

    const updateItem = (patch: Partial<FileResult>, stillProcessing: boolean) => {
      setState((prev) => {
        const nextResults = prev.results.map((item, idx) =>
          idx === index ? { ...item, ...patch } : item
        );
        const anyProcessing = stillProcessing || nextResults.some((r) => r.status === 'processing');
        return {
          isProcessing: anyProcessing,
          progress: anyProcessing ? computeOverallProgress(nextResults) : 100,
          results: nextResults,
        };
      });
    };

    updateItem(
      { config: targetConfig, status: 'processing', stage: 'reading', error: undefined, data: null },
      true
    );

    try {
      const { data, durationMs } = await processSingleFile(file, targetConfig, (stage) => {
        updateItem({ status: 'processing', stage }, true);
      });
      updateItem({ status: 'success', stage: undefined, data, durationMs }, false);
    } catch (err: unknown) {
      updateItem(
        {
          status: 'error',
          stage: undefined,
          error: err instanceof Error ? err.message : 'Có lỗi xảy ra khi xử lý file.',
        },
        false
      );
    }
  };

  const reset = () => {
    uploadedFilesRef.current = [];
    setExpandedIndex(null);
    setState({ isProcessing: false, progress: 0, results: [] });
  };

  const downloadAll = () => {
    state.results.forEach((res) => {
      if (res.status === 'success' && res.data) {
        exportToExcel(res.data, res.config, res.filename);
      }
    });
  };

  const formatDuration = (ms?: number) => {
    if (!ms) return '';
    return `${(ms / 1000).toFixed(1)}s`;
  };

  return (
    <div className="min-h-screen bg-[#f0f2f5] p-4 md:p-8">
      <div className="max-w-6xl mx-auto">
        <header className="mb-6 text-center">
          <h1 className="text-2xl font-bold text-slate-800 flex items-center justify-center gap-2">
            <FileSpreadsheet className="text-green-700" size={28} />
            Hệ thống trích xuất đáp án thông minh
          </h1>
        </header>

        <main>
          {state.results.length === 0 && !state.isProcessing && (
            <div className="max-w-xl mx-auto bg-white rounded-xl shadow-md border border-slate-200 p-8">
              <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 rounded-lg p-12 cursor-pointer hover:bg-slate-50 transition-all">
                <Upload className="text-slate-400 mb-4" size={48} />
                <span className="text-slate-700 font-semibold text-lg text-center">
                  Tải file PDF đáp án lên (có thể chọn nhiều file)
                </span>
                <p className="text-slate-500 text-xs mt-4 text-center leading-relaxed">
                  Hệ thống tự nhận diện môn học qua tên file (hỗ trợ cả tiếng Việt có dấu):<br />
                  <b>Toán</b> (12-4-6) | <b>Lí/Lý/Hóa/Sinh/Địa</b> (18-4-6)<br />
                  <b>Sử/Tin/CNNN/CNCN/KTPL</b> (24-4-0) | <b>Anh</b> (40-0-0)
                </p>
                <input type="file" multiple className="hidden" accept=".pdf" onChange={handleFileUpload} />
              </label>
            </div>
          )}

          {(state.isProcessing || state.results.length > 0) && (
            <div className="max-w-4xl mx-auto space-y-6 animate-in fade-in duration-500">
              <div className="bg-white rounded-lg shadow-xl border border-slate-300 overflow-hidden">
                <div className="p-4 bg-slate-100 border-b border-slate-300 flex justify-between items-center">
                  <span className="font-bold text-slate-800 flex items-center gap-2 uppercase tracking-tight">
                    <FileText size={20} className="text-blue-600" /> Danh sách file đã xử lý
                  </span>
                  <div className="flex gap-2">
                    <button
                      onClick={reset}
                      className="px-3 py-1.5 text-slate-500 hover:text-slate-700 hover:bg-slate-200 rounded transition-all flex items-center gap-1.5 text-sm font-semibold"
                    >
                      <RefreshCw size={16} /> Làm lại
                    </button>
                    {!state.isProcessing && state.results.some((r) => r.status === 'success') && (
                      <button
                        onClick={downloadAll}
                        className="bg-green-700 text-white px-5 py-2 rounded font-bold flex items-center gap-2 hover:bg-green-800 transition-all shadow-md"
                      >
                        <Download size={18} /> Tải tất cả Excel
                      </button>
                    )}
                  </div>
                </div>

                <div className="p-4">
                  {state.isProcessing && (
                    <div className="mb-6">
                      <div className="flex justify-between text-sm font-medium text-slate-600 mb-2">
                        <span>Đang xử lý ({state.results.filter((r) => r.status === 'success' || r.status === 'error').length}/{state.results.length} file)...</span>
                        <span>{state.progress}%</span>
                      </div>
                      <div className="w-full bg-slate-200 rounded-full h-2.5 overflow-hidden">
                        <div
                          className="bg-blue-600 h-2.5 rounded-full transition-all duration-300"
                          style={{ width: `${Math.max(state.progress, 5)}%` }}
                        ></div>
                      </div>
                    </div>
                  )}

                  <div className="space-y-3">
                    {state.results.map((res, idx) => (
                      <div
                        key={idx}
                        className="border border-slate-200 rounded-lg bg-slate-50 overflow-hidden"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4">
                          <div className="flex items-center gap-3 min-w-0">
                            {res.status === 'pending' && <Loader2 className="text-slate-400 shrink-0" size={20} />}
                            {res.status === 'processing' && <Loader2 className="animate-spin text-blue-600 shrink-0" size={20} />}
                            {res.status === 'success' && <CheckCircle2 className="text-green-600 shrink-0" size={20} />}
                            {res.status === 'error' && <XCircle className="text-red-600 shrink-0" size={20} />}

                            <div className="min-w-0">
                              <p className="font-semibold text-slate-800 truncate">{res.filename}</p>
                              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5">
                                <span>
                                  Môn: <b className="text-slate-700">{res.config.name}</b> ({res.config.p1Count}-{res.config.p2Count}-{res.config.p3Count})
                                </span>
                                {res.status === 'processing' && (
                                  <span className="text-blue-600 font-medium">
                                    · {res.stage === 'reading' ? 'Đang đọc PDF...' : 'Đang trích xuất đáp án...'}
                                  </span>
                                )}
                                {res.status === 'success' && res.data && (
                                  <span className="text-green-700 font-medium">
                                    · {res.data.length} mã đề{res.durationMs ? ` (${formatDuration(res.durationMs)})` : ''}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {res.status !== 'processing' && (
                              <select
                                aria-label={`Chọn môn cho ${res.filename}`}
                                value={res.config.id}
                                onChange={(e) => {
                                  const selected = SUBJECT_LIST.find((s) => s.id === e.target.value);
                                  if (selected) retrySingleFile(idx, selected);
                                }}
                                className="text-xs border border-slate-300 rounded px-2 py-1.5 bg-white text-slate-700 focus:outline-none focus:border-blue-500"
                              >
                                {SUBJECT_LIST.map((subject) => (
                                  <option key={subject.id} value={subject.id}>
                                    {subject.name} ({subject.p1Count}-{subject.p2Count}-{subject.p3Count})
                                  </option>
                                ))}
                              </select>
                            )}

                            {res.status === 'error' && (
                              <div className="flex items-center gap-2">
                                <span className="text-xs text-red-600 flex items-center gap-1 max-w-[220px]">
                                  <AlertCircle size={14} className="shrink-0" /> {res.error}
                                </span>
                                <button
                                  onClick={() => retrySingleFile(idx)}
                                  className="flex items-center gap-1 px-2.5 py-1.5 bg-slate-200 text-slate-700 hover:bg-slate-300 rounded text-xs font-semibold transition-colors"
                                >
                                  <RotateCcw size={14} /> Thử lại
                                </button>
                              </div>
                            )}

                            {res.status === 'success' && res.data && (
                              <>
                                <button
                                  onClick={() => setExpandedIndex(expandedIndex === idx ? null : idx)}
                                  className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-200 text-slate-700 hover:bg-slate-300 rounded text-sm font-semibold transition-colors"
                                >
                                  {expandedIndex === idx ? <EyeOff size={15} /> : <Eye size={15} />}
                                  {expandedIndex === idx ? 'Ẩn bảng' : 'Xem bảng'}
                                </button>
                                <button
                                  onClick={() => exportToExcel(res.data!, res.config, res.filename)}
                                  className="flex items-center gap-1.5 px-3 py-1.5 bg-green-100 text-green-700 hover:bg-green-200 rounded text-sm font-semibold transition-colors"
                                >
                                  <FileSpreadsheet size={16} /> Tải Excel
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {expandedIndex === idx && res.status === 'success' && res.data && (
                          <div className="overflow-x-auto p-4 bg-white border-t border-slate-200">
                            <table className="w-full text-[13px] border-collapse border-[1.5px] border-black font-sans">
                              <thead>
                                <tr className="bg-white font-bold">
                                  <td className="border border-black px-3 py-1.5 text-center bg-[#FFF2CC] min-w-[100px]">
                                    Câu\Mã đề
                                  </td>
                                  {res.data.map((exam) => (
                                    <td
                                      key={exam.examCode}
                                      className="border border-black px-3 py-1.5 text-center text-black"
                                    >
                                      {exam.examCode}
                                    </td>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {Array.from({ length: res.config.p1Count }).map((_, i) => (
                                  <tr key={`p1-${i}`}>
                                    <td className="border border-black px-3 py-0.5 text-center bg-[#FFF2CC] font-bold">
                                      {i + 1}
                                    </td>
                                    {res.data?.map((exam) => (
                                      <td
                                        key={exam.examCode}
                                        className="border border-black px-3 py-0.5 text-center bg-white font-medium"
                                      >
                                        {exam.part1[i] || ''}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                                {Array.from({ length: res.config.p2Count }).map((_, i) => (
                                  <tr key={`p2-${i}`}>
                                    <td className="border border-black px-3 py-0.5 text-center bg-[#E2EFDA] font-bold">
                                      {i + 1}
                                    </td>
                                    {res.data?.map((exam) => (
                                      <td
                                        key={exam.examCode}
                                        className="border border-black px-3 py-0.5 text-center bg-white font-medium"
                                      >
                                        {exam.part2[i] || ''}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                                {Array.from({ length: res.config.p3Count }).map((_, i) => (
                                  <tr key={`p3-${i}`}>
                                    <td className="border border-black px-3 py-0.5 text-center bg-[#C6E0B4] font-bold">
                                      {i + 1}
                                    </td>
                                    {res.data?.map((exam) => (
                                      <td
                                        key={exam.examCode}
                                        className="border border-black px-3 py-0.5 text-center bg-white font-medium"
                                      >
                                        {exam.part3[i] || ''}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};

export default App;
