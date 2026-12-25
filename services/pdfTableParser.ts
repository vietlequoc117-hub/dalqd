import { ExamData, SubjectConfig } from '../types';

export interface PdfTextToken {
  str: string;
  x: number;
  y: number;
  width: number;
}

export interface PdfPageTokens {
  pageNum: number;
  tokens: PdfTextToken[];
}

interface TextRow {
  y: number;
  tokens: PdfTextToken[];
  fullText: string;
}

interface ClusteredCell {
  text: string;
  minX: number;
  maxX: number;
  cx: number;
  tokens: PdfTextToken[];
}

interface HeaderColumn {
  code: string;
  cx: number;
}

interface QuestionColumn {
  qNum: number;
  cx: number;
}

interface HorizontalZone {
  examCode: string | null;
  minX: number;
  maxX: number;
  questionHeader: {
    labelRightX: number;
    columns: QuestionColumn[];
    isExamCodePerRow: boolean;
  } | null;
}

interface ExamAccumulator {
  examCode: string;
  part1: Map<number, string>;
  part2Sub: Map<number, Partial<Record<'a' | 'b' | 'c' | 'd', string>>>;
  part2Full: Map<number, string>;
  part3: Map<number, string>;
}

const ROW_Y_TOLERANCE = 4.5;

function normalizeVietnameseUpper(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐðÐ]/g, 'D')
    .toUpperCase();
}

function groupTokensIntoRows(tokens: PdfTextToken[]): TextRow[] {
  const valid = tokens.filter((t) => t.str.trim().length > 0);
  if (valid.length === 0) return [];

  const sorted = [...valid].sort((a, b) => {
    if (Math.abs(b.y - a.y) > ROW_Y_TOLERANCE) return b.y - a.y;
    return a.x - b.x;
  });

  const rows: { ySum: number; count: number; tokens: PdfTextToken[] }[] = [];

  for (const token of sorted) {
    let bestRow: (typeof rows)[number] | null = null;
    let bestDiff = Infinity;

    for (const row of rows) {
      const avgY = row.ySum / row.count;
      const diff = Math.abs(avgY - token.y);
      if (diff <= ROW_Y_TOLERANCE && diff < bestDiff) {
        bestDiff = diff;
        bestRow = row;
      }
    }

    if (bestRow) {
      bestRow.tokens.push(token);
      bestRow.ySum += token.y;
      bestRow.count += 1;
    } else {
      rows.push({ ySum: token.y, count: 1, tokens: [token] });
    }
  }

  return rows
    .sort((a, b) => b.ySum / b.count - a.ySum / a.count)
    .map((row) => {
      const ordered = row.tokens.sort((a, b) => a.x - b.x);
      return {
        y: row.ySum / row.count,
        tokens: ordered,
        fullText: ordered.map((t) => t.str.trim()).join(' '),
      };
    });
}

function stitchTokens(tokens: PdfTextToken[]): string {
  if (tokens.length === 0) return '';
  const ordered = [...tokens].sort((a, b) => a.x - b.x);
  let result = ordered[0].str.trim();
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1];
    const curr = ordered[i];
    const prevRight = prev.x + Math.max(prev.width, 0);
    const gap = curr.x - prevRight;
    const text = curr.str.trim();
    if (!text) continue;
    if (gap > 2.5) {
      result += ' ' + text;
    } else {
      result += text;
    }
  }
  return result.trim();
}

function clusterRowTokens(tokens: PdfTextToken[], maxGap = 6): ClusteredCell[] {
  const ordered = [...tokens].sort((a, b) => a.x - b.x);
  const clusters: PdfTextToken[][] = [];

  for (const token of ordered) {
    const last = clusters[clusters.length - 1];
    if (last) {
      const prev = last[last.length - 1];
      const gap = token.x - (prev.x + Math.max(prev.width, 0));
      if (gap < maxGap) {
        last.push(token);
        continue;
      }
    }
    clusters.push([token]);
  }

  return clusters.map((group) => {
    const minX = Math.min(...group.map((t) => t.x));
    const maxX = Math.max(...group.map((t) => t.x + Math.max(t.width, 0)));
    return {
      text: stitchTokens(group),
      minX,
      maxX,
      cx: (minX + maxX) / 2,
      tokens: group,
    };
  });
}

function extractExamCode(raw: string): string | null {
  const cleaned = normalizeVietnameseUpper(raw)
    .replace(/^(MA\s*DE|MADE|MD|DE(?:\s*SO)?)\s*[:.-]?\s*/i, '')
    .trim();
  if (/^\d{3,4}$/.test(cleaned)) return cleaned;
  if (/^[A-Z]?\d{3,4}[A-Z]?$/i.test(cleaned)) return cleaned;
  return null;
}

function detectExamCodeHeadings(row: TextRow): { code: string; cx: number }[] | null {
  // Use slightly wider gap (14pt) so "Mã đề 0101" stays in one heading cell,
  // while two side-by-side tables ("Mã đề 0101" ... "Mã đề 0102") remain separate
  const cells = clusterRowTokens(row.tokens, 14);
  if (cells.length === 0) return null;

  const headings: { code: string; cx: number }[] = [];
  for (const cell of cells) {
    const norm = normalizeVietnameseUpper(cell.text).replace(/\s+/g, ' ').trim();
    const match = norm.match(/^(?:MA\s*DE|MADE|MD|DE(?:\s*SO)?)\s*[:.-]?\s*([A-Z]?\d{3,4}[A-Z]?)$/i);
    if (!match) return null;
    headings.push({ code: match[1].trim(), cx: cell.cx });
  }

  return headings.length > 0 ? headings : null;
}

function isHeaderLabelCell(raw: string): boolean {
  const norm = normalizeVietnameseUpper(raw).replace(/\s+/g, ' ').trim();
  if (/\d/.test(norm)) return false;
  return /^(CAU(\s*[/\\-]\s*MA\s*DE|\s*HOI)?|MA\s*DE|MADE|TT|STT|DE\s*THI)$/.test(norm);
}

function isExamCodePerRowHeaderLabel(raw: string): boolean {
  const norm = normalizeVietnameseUpper(raw).replace(/\s+/g, ' ').trim();
  if (/\d/.test(norm)) return false;
  return /^(MA\s*DE|MADE|DE\s*THI|MD)(\s*[/\\-]\s*CAU)?$/.test(norm);
}

interface ParsedRowLabel {
  kind: 'number' | 'subpart' | 'subpart_only';
  questionNum?: number;
  subPart?: 'a' | 'b' | 'c' | 'd';
}

function parseRowLabel(label: string): ParsedRowLabel | null {
  const cleaned = normalizeVietnameseUpper(label)
    .replace(/^CAU\s*/i, '')
    .trim();

  const numSub = cleaned.match(/^(\d{1,2})\s*[.\-)]?\s*([ABCD])\)?\.?$/i);
  if (numSub) {
    return {
      kind: 'subpart',
      questionNum: parseInt(numSub[1], 10),
      subPart: numSub[2].toLowerCase() as 'a' | 'b' | 'c' | 'd',
    };
  }

  const subOnly = cleaned.match(/^([ABCD])\)?\.?$/i);
  if (subOnly) {
    return {
      kind: 'subpart_only',
      subPart: subOnly[1].toLowerCase() as 'a' | 'b' | 'c' | 'd',
    };
  }

  const numOnly = cleaned.match(/^(\d{1,2})[.):]?$/);
  if (numOnly) {
    return {
      kind: 'number',
      questionNum: parseInt(numOnly[1], 10),
    };
  }

  return null;
}

function detectExamCodeHeaderRow(
  row: TextRow
): { labelRightX: number; columns: HeaderColumn[] } | null {
  const cells = clusterRowTokens(row.tokens, 6);
  if (cells.length === 0) return null;

  // Never treat a question data row (e.g., "Câu 4 | 35 | 124 | 2 | 1" or "1 | 101 | 202") as a header row
  if (parseRowLabel(cells[0].text) !== null) {
    return null;
  }

  let startIdx = 0;
  let hasLabelHeader = false;
  if (isHeaderLabelCell(cells[0].text)) {
    hasLabelHeader = true;
    startIdx = 1;
  }

  const candidateCodeCells = cells.slice(startIdx);
  if (candidateCodeCells.length === 0) return null;
  if (!hasLabelHeader && candidateCodeCells.length < 2) return null;

  const extractedCodes: HeaderColumn[] = [];
  for (const cell of candidateCodeCells) {
    const code = extractExamCode(cell.text);
    if (!code) return null;
    extractedCodes.push({ code, cx: cell.cx });
  }

  const uniqueCodes = new Set(extractedCodes.map((c) => c.code));
  if (uniqueCodes.size !== extractedCodes.length) {
    return null;
  }

  const firstCodeCell = candidateCodeCells[0];
  let labelRightX: number;
  if (hasLabelHeader) {
    labelRightX = (cells[0].maxX + firstCodeCell.minX) / 2;
  } else if (extractedCodes.length > 1) {
    const avgColWidth =
      (extractedCodes[extractedCodes.length - 1].cx - extractedCodes[0].cx) /
      (extractedCodes.length - 1);
    labelRightX = extractedCodes[0].cx - avgColWidth / 2;
  } else {
    labelRightX = firstCodeCell.minX - 10;
  }

  return {
    labelRightX,
    columns: extractedCodes,
  };
}

function detectQuestionHeaderInTokens(
  tokens: PdfTextToken[],
  maxQuestionNum: number
): { labelRightX: number; columns: QuestionColumn[]; isExamCodePerRow: boolean } | null {
  const cells = clusterRowTokens(tokens, 6);
  if (cells.length < 2) return null;

  // Never treat a question data row ("Câu 4 | ...") as a header
  if (parseRowLabel(cells[0].text) !== null) {
    return null;
  }

  let startIdx = 0;
  let hasLabelHeader = false;
  let isExamCodePerRow = false;

  if (isHeaderLabelCell(cells[0].text)) {
    hasLabelHeader = true;
    isExamCodePerRow = isExamCodePerRowHeaderLabel(cells[0].text);
    startIdx = 1;
  }

  const qCells = cells.slice(startIdx);
  if (qCells.length < 2) return null;

  const columns: QuestionColumn[] = [];
  let prevNum = 0;
  for (const cell of qCells) {
    const cleaned = normalizeVietnameseUpper(cell.text)
      .replace(/^CAU\s*/i, '')
      .replace(/[.):]$/, '')
      .trim();
    if (!/^\d{1,2}$/.test(cleaned)) return null;
    const num = parseInt(cleaned, 10);
    if (num < 1 || num > maxQuestionNum || num <= prevNum) return null;
    prevNum = num;
    columns.push({ qNum: num, cx: cell.cx });
  }

  const firstQCell = qCells[0];
  let labelRightX: number;
  if (hasLabelHeader) {
    labelRightX = (cells[0].maxX + firstQCell.minX) / 2;
  } else {
    const avgColWidth =
      (columns[columns.length - 1].cx - columns[0].cx) / (columns.length - 1);
    labelRightX = columns[0].cx - avgColWidth / 2;
  }

  return {
    labelRightX,
    columns,
    isExamCodePerRow,
  };
}

function detectSection(rowText: string): 1 | 2 | 3 | null {
  const norm = normalizeVietnameseUpper(rowText).trim();
  if (/\bPHAN\s*(III|3)\b/.test(norm) || /^III\s*[.:)]/.test(norm) || /TRA LOI NGAN/.test(norm)) {
    return 3;
  }
  if (/\bPHAN\s*(II|2)\b/.test(norm) || /^II\s*[.:)]/.test(norm) || /DUNG\s*[-–/]?\s*SAI/.test(norm)) {
    return 2;
  }
  if (
    /\bPHAN\s*(I|1)\b/.test(norm) ||
    /^I\s*[.:)]/.test(norm) ||
    /NHIEU PHUONG AN/.test(norm) ||
    /NHIEU LUA CHON/.test(norm)
  ) {
    return 1;
  }
  return null;
}

function parseTrueFalseChar(raw: string): 'D' | 'S' | null {
  const trimmed = raw.trim();
  if (/^[DĐÐdđð]$/.test(trimmed)) return 'D';
  if (/^[Ss]$/.test(trimmed)) return 'S';
  return null;
}

function parsePart2FullCell(raw: string): string | null {
  const norm = normalizeVietnameseUpper(raw);
  const labeledMatches = Array.from(norm.matchAll(/\b([ABCD])\s*[:)\-.\s]+\s*([DS])\b/g));
  if (labeledMatches.length === 4) {
    const map: Record<string, string> = {};
    for (const m of labeledMatches) {
      map[m[1]] = m[2];
    }
    if (map.A && map.B && map.C && map.D) {
      return `${map.A}${map.B}${map.C}${map.D}`;
    }
  }

  const stripped = norm.replace(/[\s\-–/,;.]+/g, '');
  if (/^[DS]{4}$/.test(stripped)) {
    return stripped;
  }

  return null;
}

function parsePart1Cell(raw: string): string | null {
  const trimmed = raw.trim().toUpperCase();
  if (/^[ABCD]$/.test(trimmed)) return trimmed;
  return null;
}

function parsePart3Cell(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/[−–—]/g, '-')
    .replace(/\s+/g, '');
  if (!cleaned) return null;
  if (/^[+-]?\d+([.,/]\d+)?$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

function mapTokensToColumns<K extends string | number>(
  tokens: PdfTextToken[],
  labelRightX: number,
  columns: { key: K; cx: number }[]
): { label: string; cells: Map<K, string> } {
  const labelTokens: PdfTextToken[] = [];
  const colBuckets: PdfTextToken[][] = columns.map(() => []);

  const boundaries: number[] = [];
  for (let i = 0; i < columns.length - 1; i++) {
    boundaries.push((columns[i].cx + columns[i + 1].cx) / 2);
  }

  const avgColWidth =
    columns.length > 1
      ? (columns[columns.length - 1].cx - columns[0].cx) / (columns.length - 1)
      : 60;
  const maxRightX = columns[columns.length - 1].cx + avgColWidth * 0.75;

  for (const token of tokens) {
    const cx = token.x + Math.max(token.width, 0) / 2;
    if (cx < labelRightX) {
      labelTokens.push(token);
      continue;
    }
    if (cx > maxRightX) {
      continue;
    }

    let colIdx = 0;
    while (colIdx < boundaries.length && cx > boundaries[colIdx]) {
      colIdx++;
    }
    colBuckets[colIdx].push(token);
  }

  const cells = new Map<K, string>();
  columns.forEach((col, idx) => {
    const text = stitchTokens(colBuckets[idx]);
    if (text) {
      cells.set(col.key, text);
    }
  });

  return {
    label: stitchTokens(labelTokens),
    cells,
  };
}

function buildHorizontalZones(headings: { code: string; cx: number }[]): HorizontalZone[] {
  const ordered = [...headings].sort((a, b) => a.cx - b.cx);
  return ordered.map((h, idx) => {
    const minX = idx === 0 ? -Infinity : (ordered[idx - 1].cx + h.cx) / 2;
    const maxX = idx === ordered.length - 1 ? Infinity : (h.cx + ordered[idx + 1].cx) / 2;
    return {
      examCode: h.code,
      minX,
      maxX,
      questionHeader: null,
    };
  });
}

function getZoneTokens(tokens: PdfTextToken[], zone: HorizontalZone): PdfTextToken[] {
  return tokens.filter((t) => {
    const cx = t.x + Math.max(t.width, 0) / 2;
    return cx >= zone.minX && cx < zone.maxX;
  });
}

export function tryParseExamTablesDeterministically(
  pages: PdfPageTokens[],
  config: SubjectConfig
): ExamData[] | null {
  const examOrder: string[] = [];
  const accumulators = new Map<string, ExamAccumulator>();
  const maxQ = Math.max(config.p1Count, config.p2Count, config.p3Count, 40);

  const getAcc = (code: string): ExamAccumulator => {
    let acc = accumulators.get(code);
    if (!acc) {
      acc = {
        examCode: code,
        part1: new Map(),
        part2Sub: new Map(),
        part2Full: new Map(),
        part3: new Map(),
      };
      accumulators.set(code, acc);
      examOrder.push(code);
    }
    return acc;
  };

  let activeSection: 1 | 2 | 3 | null = null;
  let activeExamHeader: { labelRightX: number; columns: HeaderColumn[] } | null = null;
  let activeZones: HorizontalZone[] = [];
  let currentSubOnlyQuestion = 0;

  for (const page of pages) {
    const rows = groupTokensIntoRows(page.tokens);

    for (const row of rows) {
      const detectedSec = detectSection(row.fullText);
      if (detectedSec !== null) {
        activeSection = detectedSec;
        currentSubOnlyQuestion = 0;
        continue;
      }

      // 1. Check for per-exam-code headings (e.g., "Mã đề 0101" or side-by-side "Mã đề 0101   Mã đề 0102")
      const headings = detectExamCodeHeadings(row);
      if (headings) {
        activeExamHeader = null;
        activeZones = buildHorizontalZones(headings);
        for (const h of headings) {
          getAcc(h.code);
        }
        continue;
      }

      // 2. Check for multi-exam-code vertical table header (e.g., "Câu | 0501 | 0502 | 0503")
      const examHeader = detectExamCodeHeaderRow(row);
      if (examHeader) {
        activeExamHeader = examHeader;
        activeZones = [];
        for (const col of examHeader.columns) {
          getAcc(col.code);
        }
        continue;
      }

      // 3. Check for standalone horizontal table where each row is an exam code (e.g., "Mã đề | 1 | 2 | ... | 12")
      if (activeZones.length === 0) {
        const wholeRowQHeader = detectQuestionHeaderInTokens(row.tokens, maxQ);
        if (wholeRowQHeader && wholeRowQHeader.isExamCodePerRow) {
          activeExamHeader = null;
          activeZones = [
            {
              examCode: null,
              minX: -Infinity,
              maxX: Infinity,
              questionHeader: wholeRowQHeader,
            },
          ];
          continue;
        }
      }

      // 4. Process horizontal per-exam-code zones (e.g., "Mã đề 0101" -> "Câu | 1 | 2 | 3 | 4" -> "a) | Đ | Đ | Đ | Đ")
      if (activeZones.length > 0) {
        let handledAnyZone = false;

        for (const zone of activeZones) {
          const zTokens = getZoneTokens(row.tokens, zone);
          if (zTokens.length === 0) continue;

          // Check if this row is a question-number header ("Câu | 1 | 2 | 3 | 4") inside this zone
          const qHeader = detectQuestionHeaderInTokens(zTokens, maxQ);
          if (qHeader) {
            zone.questionHeader = qHeader;
            handledAnyZone = true;
            continue;
          }

          if (!zone.questionHeader) continue;

          const { label, cells } = mapTokensToColumns(
            zTokens,
            zone.questionHeader.labelRightX,
            zone.questionHeader.columns.map((c) => ({ key: c.qNum, cx: c.cx }))
          );

          if (cells.size === 0) continue;
          handledAnyZone = true;

          // Determine target exam code (either from zone heading or from row label in Mã-đề-per-row table)
          let targetCode = zone.examCode;
          if (!targetCode && zone.questionHeader.isExamCodePerRow) {
            targetCode = extractExamCode(label);
          }
          if (!targetCode) continue;

          const acc = getAcc(targetCode);
          const cellValues = Array.from(cells.values());
          const labelNorm = normalizeVietnameseUpper(label).trim();

          // Check for Part II sub-part row: "a)", "b)", "c)", "d)"
          const subMatch = labelNorm.match(/^([ABCD])[).:]?$/);
          if (subMatch && !zone.questionHeader.isExamCodePerRow) {
            const tfCount = cellValues.filter((v) => parseTrueFalseChar(v) !== null).length;
            if (tfCount >= Math.ceil(cellValues.length * 0.6)) {
              const subKey = subMatch[1].toLowerCase() as 'a' | 'b' | 'c' | 'd';
              for (const [qNum, val] of cells.entries()) {
                if (qNum < 1 || qNum > config.p2Count) continue;
                const tf = parseTrueFalseChar(val);
                if (tf) {
                  const existing = acc.part2Sub.get(qNum) || {};
                  existing[subKey] = tf;
                  acc.part2Sub.set(qNum, existing);
                }
              }
              activeSection = 2;
              continue;
            }
          }

          // Otherwise check Part I (A/B/C/D), Part II full (DSSD), or Part III (numeric)
          const p1Matches = cellValues.filter((v) => parsePart1Cell(v) !== null).length;
          const p2FullMatches = cellValues.filter((v) => parsePart2FullCell(v) !== null).length;
          const p3Matches = cellValues.filter((v) => parsePart3Cell(v) !== null).length;

          let targetSection: 1 | 2 | 3 | null = activeSection;
          if (p2FullMatches >= Math.ceil(cellValues.length * 0.6) && config.p2Count > 0) {
            targetSection = 2;
          } else if (p1Matches >= Math.ceil(cellValues.length * 0.6)) {
            targetSection = 1;
          } else if (p3Matches >= Math.ceil(cellValues.length * 0.6) && config.p3Count > 0) {
            targetSection = 3;
          }

          if (targetSection === 1) {
            for (const [qNum, val] of cells.entries()) {
              if (qNum < 1 || qNum > config.p1Count) continue;
              const ans = parsePart1Cell(val);
              if (ans) acc.part1.set(qNum, ans);
            }
          } else if (targetSection === 2) {
            for (const [qNum, val] of cells.entries()) {
              if (qNum < 1 || qNum > config.p2Count) continue;
              const ans = parsePart2FullCell(val);
              if (ans) acc.part2Full.set(qNum, ans);
            }
          } else if (targetSection === 3) {
            for (const [qNum, val] of cells.entries()) {
              if (qNum < 1 || qNum > config.p3Count) continue;
              const ans = parsePart3Cell(val);
              if (ans !== null) acc.part3.set(qNum, ans);
            }
          }
        }

        if (handledAnyZone) continue;
      }

      // 5. Process multi-exam-code vertical table ("Câu | 0501 | 0502 | ...")
      if (!activeExamHeader) continue;

      const { label, cells } = mapTokensToColumns(
        row.tokens,
        activeExamHeader.labelRightX,
        activeExamHeader.columns.map((c) => ({ key: c.code, cx: c.cx }))
      );

      if (!label || cells.size === 0) continue;

      const parsedLabel = parseRowLabel(label);
      if (!parsedLabel) continue;

      if (parsedLabel.kind === 'subpart' || parsedLabel.kind === 'subpart_only') {
        const sub = parsedLabel.subPart!;
        let qNum: number;

        if (parsedLabel.kind === 'subpart') {
          qNum = parsedLabel.questionNum!;
          currentSubOnlyQuestion = qNum;
        } else {
          if (sub === 'a') {
            currentSubOnlyQuestion += 1;
          }
          qNum = currentSubOnlyQuestion;
        }

        if (qNum < 1 || qNum > config.p2Count) continue;

        let matchedAny = false;
        for (const [code, cellVal] of cells.entries()) {
          const tf = parseTrueFalseChar(cellVal);
          if (tf) {
            const acc = getAcc(code);
            const existing = acc.part2Sub.get(qNum) || {};
            existing[sub] = tf;
            acc.part2Sub.set(qNum, existing);
            matchedAny = true;
          }
        }
        if (matchedAny) {
          activeSection = 2;
        }
        continue;
      }

      const qNum = parsedLabel.questionNum!;
      const cellValues = Array.from(cells.values());
      const p1Matches = cellValues.filter((v) => parsePart1Cell(v) !== null).length;
      const p2FullMatches = cellValues.filter((v) => parsePart2FullCell(v) !== null).length;
      const p3Matches = cellValues.filter((v) => parsePart3Cell(v) !== null).length;

      let targetSection: 1 | 2 | 3 | null = activeSection;

      if (p2FullMatches >= Math.ceil(cellValues.length * 0.6) && config.p2Count > 0 && qNum <= config.p2Count) {
        targetSection = 2;
      } else if (p1Matches >= Math.ceil(cellValues.length * 0.6) && qNum <= config.p1Count) {
        targetSection = 1;
      } else if (p3Matches >= Math.ceil(cellValues.length * 0.6) && config.p3Count > 0 && qNum <= config.p3Count) {
        targetSection = 3;
      }

      if (targetSection === 1 && qNum >= 1 && qNum <= config.p1Count) {
        for (const [code, cellVal] of cells.entries()) {
          const ans = parsePart1Cell(cellVal);
          if (ans) getAcc(code).part1.set(qNum, ans);
        }
      } else if (targetSection === 2 && qNum >= 1 && qNum <= config.p2Count) {
        for (const [code, cellVal] of cells.entries()) {
          const ans = parsePart2FullCell(cellVal);
          if (ans) getAcc(code).part2Full.set(qNum, ans);
        }
      } else if (targetSection === 3 && qNum >= 1 && qNum <= config.p3Count) {
        for (const [code, cellVal] of cells.entries()) {
          const ans = parsePart3Cell(cellVal);
          if (ans !== null) getAcc(code).part3.set(qNum, ans);
        }
      }
    }
  }

  if (examOrder.length === 0) return null;

  const results: ExamData[] = [];

  for (const code of examOrder) {
    const acc = accumulators.get(code)!;

    const part1: string[] = [];
    for (let q = 1; q <= config.p1Count; q++) {
      const val = acc.part1.get(q);
      if (!val) return null;
      part1.push(val);
    }

    const part2: string[] = [];
    for (let q = 1; q <= config.p2Count; q++) {
      const subObj = acc.part2Sub.get(q);
      if (subObj && subObj.a && subObj.b && subObj.c && subObj.d) {
        part2.push(`${subObj.a}${subObj.b}${subObj.c}${subObj.d}`);
      } else {
        const fullVal = acc.part2Full.get(q);
        if (!fullVal || !/^[DS]{4}$/.test(fullVal)) return null;
        part2.push(fullVal);
      }
    }

    const part3: string[] = [];
    for (let q = 1; q <= config.p3Count; q++) {
      const val = acc.part3.get(q);
      if (!val) return null;
      part3.push(val);
    }

    results.push({
      examCode: code,
      part1,
      part2,
      part3,
    });
  }

  return results;
}

export function buildColumnAlignedText(pages: PdfPageTokens[]): string {
  const outputPages: string[] = [];
  let activeExamHeader: { labelRightX: number; columns: HeaderColumn[] } | null = null;
  let activeZones: HorizontalZone[] = [];

  for (const page of pages) {
    const rows = groupTokensIntoRows(page.tokens);
    const lines: string[] = [];

    for (const row of rows) {
      if (detectSection(row.fullText) !== null) {
        lines.push(row.fullText);
        continue;
      }

      const headings = detectExamCodeHeadings(row);
      if (headings) {
        activeExamHeader = null;
        activeZones = buildHorizontalZones(headings);
        lines.push(`MÃ ĐỀ: ${headings.map((h) => h.code).join(' | ')}`);
        continue;
      }

      const examHeader = detectExamCodeHeaderRow(row);
      if (examHeader) {
        activeExamHeader = examHeader;
        activeZones = [];
        lines.push(`HEADER Mã đề: ${examHeader.columns.map((c) => c.code).join(', ')}`);
        continue;
      }

      if (activeZones.length === 0) {
        const wholeRowQHeader = detectQuestionHeaderInTokens(row.tokens, 40);
        if (wholeRowQHeader && wholeRowQHeader.isExamCodePerRow) {
          activeExamHeader = null;
          activeZones = [
            {
              examCode: null,
              minX: -Infinity,
              maxX: Infinity,
              questionHeader: wholeRowQHeader,
            },
          ];
          lines.push(`HEADER Câu: ${wholeRowQHeader.columns.map((c) => c.qNum).join(', ')}`);
          continue;
        }
      }

      if (activeZones.length > 0) {
        const zoneLines: string[] = [];
        for (const zone of activeZones) {
          const zTokens = getZoneTokens(row.tokens, zone);
          if (zTokens.length === 0) continue;

          const qHeader = detectQuestionHeaderInTokens(zTokens, 40);
          if (qHeader) {
            zone.questionHeader = qHeader;
            const prefix = zone.examCode ? `[Mã đề ${zone.examCode}] ` : '';
            zoneLines.push(`${prefix}HEADER Câu: ${qHeader.columns.map((c) => c.qNum).join(', ')}`);
            continue;
          }

          if (zone.questionHeader) {
            const { label, cells } = mapTokensToColumns(
              zTokens,
              zone.questionHeader.labelRightX,
              zone.questionHeader.columns.map((c) => ({ key: c.qNum, cx: c.cx }))
            );
            if (cells.size > 0) {
              const prefix = zone.examCode ? `[Mã đề ${zone.examCode}] ` : '';
              const pairs = zone.questionHeader.columns
                .filter((col) => cells.has(col.qNum))
                .map((col) => `[Câu ${col.qNum}]=${cells.get(col.qNum)}`);
              zoneLines.push(`${prefix}${label || 'Đáp án'}: ${pairs.join(' | ')}`);
              continue;
            }
          }
        }
        if (zoneLines.length > 0) {
          lines.push(...zoneLines);
          continue;
        }
      }

      if (activeExamHeader) {
        const { label, cells } = mapTokensToColumns(
          row.tokens,
          activeExamHeader.labelRightX,
          activeExamHeader.columns.map((c) => ({ key: c.code, cx: c.cx }))
        );
        if (label && cells.size > 0) {
          const pairs = activeExamHeader.columns
            .filter((col) => cells.has(col.code))
            .map((col) => `[${col.code}]=${cells.get(col.code)}`);
          lines.push(`${label}: ${pairs.join(' | ')}`);
          continue;
        }
      }

      lines.push(row.tokens.map((t) => t.str.trim()).join(' | '));
    }

    if (lines.length > 0) {
      outputPages.push(`--- Trang ${page.pageNum} ---\n${lines.join('\n')}`);
    }
  }

  return outputPages.join('\n\n').trim();
}
