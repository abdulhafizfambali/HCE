import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  extractOfficeDocumentText,
  inferAttachmentDescriptor,
} from './attachmentParser.ts';

describe('inferAttachmentDescriptor', () => {
  it('classifies photos, videos, PDFs, Office files, and HTML/CSS files accurately', () => {
    assert.deepEqual(inferAttachmentDescriptor('diagram.png', ''), {
      mode: 'binary',
      category: 'image',
      mimeType: 'image/png',
    });
    assert.deepEqual(inferAttachmentDescriptor('lecture.mp4', ''), {
      mode: 'binary',
      category: 'video',
      mimeType: 'video/mp4',
    });
    assert.deepEqual(inferAttachmentDescriptor('notes.pdf', 'application/pdf'), {
      mode: 'binary',
      category: 'document',
      mimeType: 'application/pdf',
    });
    assert.equal(inferAttachmentDescriptor('essay.docx', '').mode, 'office');
    assert.equal(inferAttachmentDescriptor('slides.pptx', '').mode, 'office');
    assert.equal(inferAttachmentDescriptor('grades.xlsx', '').mode, 'office');
    assert.deepEqual(inferAttachmentDescriptor('index.html', ''), {
      mode: 'text',
      category: 'code',
      mimeType: 'text/html',
    });
    assert.deepEqual(inferAttachmentDescriptor('styles.css', ''), {
      mode: 'text',
      category: 'code',
      mimeType: 'text/css',
    });
  });
});

describe('extractOfficeDocumentText', () => {
  it('extracts paragraphs from a .docx archive', async () => {
    const zip = new JSZip();
    zip.file(
      'word/document.xml',
      `<w:document><w:body>
        <w:p><w:r><w:t>Chapter 1: Algorithms</w:t></w:r></w:p>
        <w:p><w:r><w:t>Binary search runs in O(log n).</w:t></w:r></w:p>
      </w:body></w:document>`
    );
    const buf = await zip.generateAsync({ type: 'uint8array' });
    const text = await extractOfficeDocumentText('study-guide.docx', buf);
    assert.match(text, /Chapter 1: Algorithms/);
    assert.match(text, /Binary search runs in O\(log n\)\./);
  });

  it('extracts slides in order from a .pptx archive', async () => {
    const zip = new JSZip();
    zip.file('ppt/slides/slide2.xml', '<p:sld><a:p><a:r><a:t>Second Slide</a:t></a:r></a:p></p:sld>');
    zip.file('ppt/slides/slide1.xml', '<p:sld><a:p><a:r><a:t>Title Slide</a:t></a:r></a:p></p:sld>');
    const buf = await zip.generateAsync({ type: 'uint8array' });
    const text = await extractOfficeDocumentText('deck.pptx', buf);
    assert.match(text, /--- Slide 1 ---[\s\S]*Title Slide/);
    assert.match(text, /--- Slide 2 ---[\s\S]*Second Slide/);
    assert.ok(text.indexOf('Slide 1') < text.indexOf('Slide 2'));
  });

  it('extracts sheet names, shared strings, and cell values from a .xlsx archive', async () => {
    const zip = new JSZip();
    zip.file('xl/workbook.xml', '<workbook><sheets><sheet name="Scores" sheetId="1"/></sheets></workbook>');
    zip.file('xl/sharedStrings.xml', '<sst><si><t>Student</t></si><si><t>Ali</t></si></sst>');
    zip.file(
      'xl/worksheets/sheet1.xml',
      `<worksheet><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>100</v></c></row>
        <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>98</v></c></row>
      </sheetData></worksheet>`
    );
    const buf = await zip.generateAsync({ type: 'uint8array' });
    const text = await extractOfficeDocumentText('marks.xlsx', buf);
    assert.match(text, /--- Sheet: Scores ---/);
    assert.match(text, /Student\t100/);
    assert.match(text, /Ali\t98/);
  });
});
