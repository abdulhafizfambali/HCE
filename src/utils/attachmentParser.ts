import JSZip from 'jszip';
import type { AttachmentCategory } from '../types/ide';

export const MAX_ATTACHMENT_SIZE_BYTES = 20 * 1024 * 1024; // 20 MB

export interface AttachmentDescriptor {
  mode: 'binary' | 'office' | 'text';
  category: AttachmentCategory;
  mimeType: string;
}

const EXTENSION_MIME_MAP: Record<string, { mode: 'binary' | 'office' | 'text'; category: AttachmentCategory; mimeType: string }> = {
  // Photos
  png: { mode: 'binary', category: 'image', mimeType: 'image/png' },
  jpg: { mode: 'binary', category: 'image', mimeType: 'image/jpeg' },
  jpeg: { mode: 'binary', category: 'image', mimeType: 'image/jpeg' },
  webp: { mode: 'binary', category: 'image', mimeType: 'image/webp' },
  gif: { mode: 'binary', category: 'image', mimeType: 'image/gif' },
  bmp: { mode: 'binary', category: 'image', mimeType: 'image/bmp' },
  avif: { mode: 'binary', category: 'image', mimeType: 'image/avif' },
  ico: { mode: 'binary', category: 'image', mimeType: 'image/x-icon' },

  // Videos
  mp4: { mode: 'binary', category: 'video', mimeType: 'video/mp4' },
  m4v: { mode: 'binary', category: 'video', mimeType: 'video/mp4' },
  webm: { mode: 'binary', category: 'video', mimeType: 'video/webm' },
  mov: { mode: 'binary', category: 'video', mimeType: 'video/quicktime' },
  avi: { mode: 'binary', category: 'video', mimeType: 'video/x-msvideo' },
  mkv: { mode: 'binary', category: 'video', mimeType: 'video/x-matroska' },
  ogv: { mode: 'binary', category: 'video', mimeType: 'video/ogg' },

  // Audio
  mp3: { mode: 'binary', category: 'audio', mimeType: 'audio/mpeg' },
  wav: { mode: 'binary', category: 'audio', mimeType: 'audio/wav' },
  ogg: { mode: 'binary', category: 'audio', mimeType: 'audio/ogg' },
  m4a: { mode: 'binary', category: 'audio', mimeType: 'audio/mp4' },
  aac: { mode: 'binary', category: 'audio', mimeType: 'audio/aac' },
  flac: { mode: 'binary', category: 'audio', mimeType: 'audio/flac' },

  // Documents (PDF + Office OpenXML + OpenDocument)
  pdf: { mode: 'binary', category: 'document', mimeType: 'application/pdf' },
  docx: {
    mode: 'office',
    category: 'document',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  pptx: {
    mode: 'office',
    category: 'document',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  },
  xlsx: {
    mode: 'office',
    category: 'document',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  },
  odt: { mode: 'office', category: 'document', mimeType: 'application/vnd.oasis.opendocument.text' },
  odp: { mode: 'office', category: 'document', mimeType: 'application/vnd.oasis.opendocument.presentation' },
  ods: { mode: 'office', category: 'document', mimeType: 'application/vnd.oasis.opendocument.spreadsheet' },

  // Web, Code, Config, & Plaintext documents
  html: { mode: 'text', category: 'code', mimeType: 'text/html' },
  htm: { mode: 'text', category: 'code', mimeType: 'text/html' },
  css: { mode: 'text', category: 'code', mimeType: 'text/css' },
  scss: { mode: 'text', category: 'code', mimeType: 'text/x-scss' },
  sass: { mode: 'text', category: 'code', mimeType: 'text/x-sass' },
  less: { mode: 'text', category: 'code', mimeType: 'text/x-less' },
  js: { mode: 'text', category: 'code', mimeType: 'text/javascript' },
  mjs: { mode: 'text', category: 'code', mimeType: 'text/javascript' },
  cjs: { mode: 'text', category: 'code', mimeType: 'text/javascript' },
  jsx: { mode: 'text', category: 'code', mimeType: 'text/jsx' },
  ts: { mode: 'text', category: 'code', mimeType: 'text/typescript' },
  tsx: { mode: 'text', category: 'code', mimeType: 'text/tsx' },
  py: { mode: 'text', category: 'code', mimeType: 'text/x-python' },
  json: { mode: 'text', category: 'code', mimeType: 'application/json' },
  svg: { mode: 'text', category: 'code', mimeType: 'image/svg+xml' },
  xml: { mode: 'text', category: 'code', mimeType: 'application/xml' },
  md: { mode: 'text', category: 'document', mimeType: 'text/markdown' },
  txt: { mode: 'text', category: 'document', mimeType: 'text/plain' },
  csv: { mode: 'text', category: 'document', mimeType: 'text/csv' },
  tsv: { mode: 'text', category: 'document', mimeType: 'text/tab-separated-values' },
  rtf: { mode: 'text', category: 'document', mimeType: 'application/rtf' },
  yaml: { mode: 'text', category: 'code', mimeType: 'text/yaml' },
  yml: { mode: 'text', category: 'code', mimeType: 'text/yaml' },
  sql: { mode: 'text', category: 'code', mimeType: 'application/sql' },
};

export function inferAttachmentDescriptor(
  fileName: string,
  browserMimeType = ''
): AttachmentDescriptor {
  const cleanName = fileName.trim();
  const ext = cleanName.includes('.') ? cleanName.split('.').pop()?.toLowerCase() ?? '' : '';
  const mapped = ext ? EXTENSION_MIME_MAP[ext] : undefined;
  if (mapped) {
    return {
      mode: mapped.mode,
      category: mapped.category,
      mimeType: browserMimeType.trim() || mapped.mimeType,
    };
  }

  const lowerMime = browserMimeType.trim().toLowerCase();
  if (lowerMime.startsWith('image/') && lowerMime !== 'image/svg+xml') {
    return { mode: 'binary', category: 'image', mimeType: lowerMime };
  }
  if (lowerMime.startsWith('video/')) {
    return { mode: 'binary', category: 'video', mimeType: lowerMime };
  }
  if (lowerMime.startsWith('audio/')) {
    return { mode: 'binary', category: 'audio', mimeType: lowerMime };
  }
  if (lowerMime === 'application/pdf') {
    return { mode: 'binary', category: 'document', mimeType: lowerMime };
  }
  if (
    lowerMime.includes('wordprocessingml') ||
    lowerMime.includes('presentationml') ||
    lowerMime.includes('spreadsheetml')
  ) {
    return { mode: 'office', category: 'document', mimeType: lowerMime };
  }

  return {
    mode: 'text',
    category: 'code',
    mimeType: lowerMime || 'text/plain',
  };
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function extractXmlTagRuns(xml: string, blockPattern: RegExp, runPattern: RegExp): string {
  const blocks: string[] = [];
  const blockMatches = xml.match(blockPattern);
  if (blockMatches && blockMatches.length > 0) {
    for (const block of blockMatches) {
      const texts: string[] = [];
      let m: RegExpExecArray | null;
      const re = new RegExp(runPattern.source, 'g');
      while ((m = re.exec(block)) !== null) {
        if (m[1]) texts.push(decodeXmlEntities(m[1]));
      }
      const line = texts.join('').trim();
      if (line) blocks.push(line);
    }
    return blocks.join('\n');
  }

  const fallback: string[] = [];
  let m: RegExpExecArray | null;
  const re = new RegExp(runPattern.source, 'g');
  while ((m = re.exec(xml)) !== null) {
    if (m[1]) fallback.push(decodeXmlEntities(m[1]));
  }
  return fallback.join(' ').trim();
}

function colLettersToIndex(col: string): number {
  let idx = 0;
  for (let i = 0; i < col.length; i++) {
    idx = idx * 26 + (col.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

export async function extractOfficeDocumentText(
  fileName: string,
  buffer: ArrayBuffer | Uint8Array
): Promise<string> {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  const zip = await JSZip.loadAsync(buffer);

  if (ext === 'docx') {
    const docEntry = zip.file('word/document.xml');
    if (!docEntry) throw new Error('Invalid .docx archive (missing word/document.xml).');
    const docXml = await docEntry.async('text');
    const bodyText = extractXmlTagRuns(
      docXml,
      /<w:p[\s>][\s\S]*?<\/w:p>/g,
      /<w:t[^>]*>([\s\S]*?)<\/w:t>/
    );
    return bodyText || '[Empty Word document]';
  }

  if (ext === 'pptx') {
    const slideFiles = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
        const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
        return na - nb;
      });
    if (slideFiles.length === 0) {
      throw new Error('Invalid .pptx archive (no slides found).');
    }
    const sections: string[] = [];
    for (let i = 0; i < slideFiles.length; i++) {
      const xml = await zip.file(slideFiles[i])!.async('text');
      const slideText = extractXmlTagRuns(
        xml,
        /<a:p[\s>][\s\S]*?<\/a:p>/g,
        /<a:t[^>]*>([\s\S]*?)<\/a:t>/
      );
      sections.push(`--- Slide ${i + 1} ---\n${slideText || '(no text)'}`);
    }
    return sections.join('\n\n');
  }

  if (ext === 'xlsx') {
    const sharedStrings: string[] = [];
    const ssEntry = zip.file('xl/sharedStrings.xml');
    if (ssEntry) {
      const ssXml = await ssEntry.async('text');
      const siMatches = ssXml.match(/<si[\s>][\s\S]*?<\/si>/g) ?? [];
      for (const si of siMatches) {
        const parts: string[] = [];
        const tRe = /<t[^>]*>([\s\S]*?)<\/t>/g;
        let m: RegExpExecArray | null;
        while ((m = tRe.exec(si)) !== null) {
          if (m[1]) parts.push(decodeXmlEntities(m[1]));
        }
        sharedStrings.push(parts.join(''));
      }
    }

    const sheetNames: string[] = [];
    const wbEntry = zip.file('xl/workbook.xml');
    if (wbEntry) {
      const wbXml = await wbEntry.async('text');
      const sRe = /<sheet[^>]*name="([^"]+)"/g;
      let m: RegExpExecArray | null;
      while ((m = sRe.exec(wbXml)) !== null) {
        sheetNames.push(decodeXmlEntities(m[1]));
      }
    }

    const sheetFiles = Object.keys(zip.files)
      .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
      .sort((a, b) => {
        const na = Number(a.match(/sheet(\d+)\.xml/i)?.[1] ?? 0);
        const nb = Number(b.match(/sheet(\d+)\.xml/i)?.[1] ?? 0);
        return na - nb;
      });
    if (sheetFiles.length === 0) {
      throw new Error('Invalid .xlsx archive (no worksheets found).');
    }

    const outSheets: string[] = [];
    for (let sIdx = 0; sIdx < sheetFiles.length; sIdx++) {
      const xml = await zip.file(sheetFiles[sIdx])!.async('text');
      const rows: string[] = [];
      const rowMatches = xml.match(/<row[\s>][\s\S]*?<\/row>/g) ?? [];
      for (const rowXml of rowMatches.slice(0, 500)) {
        const cells: string[] = [];
        const cellRe = /<c([^>]*)>([\s\S]*?)<\/c>/g;
        let cm: RegExpExecArray | null;
        while ((cm = cellRe.exec(rowXml)) !== null) {
          const attrs = cm[1] || '';
          const body = cm[2] || '';
          const refMatch = attrs.match(/\br="([A-Z]+)\d+"/);
          const typeMatch = attrs.match(/\bt="([^"]+)"/);
          const colIdx = refMatch ? colLettersToIndex(refMatch[1]) : cells.length;
          let value = '';
          const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
          const isMatch = body.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/is>/);
          if (typeMatch?.[1] === 's' && vMatch) {
            const strIdx = Number(vMatch[1]);
            value = sharedStrings[strIdx] ?? vMatch[1];
          } else if (typeMatch?.[1] === 'inlineStr' && isMatch) {
            value = decodeXmlEntities(isMatch[1]);
          } else if (vMatch) {
            value = decodeXmlEntities(vMatch[1]);
          }
          while (cells.length < colIdx) cells.push('');
          cells[colIdx] = value;
        }
        if (cells.some((c) => c !== '')) {
          rows.push(cells.join('\t'));
        }
      }
      const title = sheetNames[sIdx] || `Sheet${sIdx + 1}`;
      outSheets.push(`--- Sheet: ${title} ---\n${rows.join('\n') || '(empty sheet)'}`);
    }
    return outSheets.join('\n\n');
  }

  // OpenDocument (.odt, .odp, .ods)
  const contentEntry = zip.file('content.xml');
  if (contentEntry) {
    const xml = await contentEntry.async('text');
    const text = extractXmlTagRuns(
      xml,
      /<text:(?:p|h)[\s>][\s\S]*?<\/text:(?:p|h)>/g,
      /<text:(?:p|h)[^>]*>([\s\S]*?)<\/text:(?:p|h)>/
    );
    return text.replace(/<[^>]+>/g, '').trim() || '[Empty OpenDocument file]';
  }

  throw new Error(`Unsupported Office document format: ${fileName}`);
}
