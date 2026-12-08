import React, { useMemo, useState } from 'react';
import { Check, Code2, Eye, Square } from 'lucide-react';
import { getFenceBlockLabel } from '../utils/agentMessageBlocks';
import {
  parseInlineMarkdown,
  parseRichAgentMessage,
  renderLatexToSafeHtml,
  tokenizeCodeLine,
  type InlineSegment,
  type RichBlock,
  type SyntaxToken,
} from '../utils/richMessageRenderer';

interface RichMessageContentProps {
  content: string;
  CopyButton: React.ComponentType<{
    text: string;
    label?: string;
    title?: string;
    ariaLabel?: string;
    testId?: string;
  }>;
}

const TOKEN_COLORS: Record<SyntaxToken['kind'], string> = {
  plain: 'var(--hce-text)',
  keyword: '#c678dd',
  string: 'var(--hce-success)',
  comment: 'var(--hce-text-muted)',
  number: '#e5c07b',
  type: '#56b6c2',
  operator: 'var(--hce-text-muted)',
};

const InlineSegmentList: React.FC<{ segments: InlineSegment[] }> = ({ segments }) => (
  <>
    {segments.map((seg, idx) => {
      if (seg.type === 'text') {
        return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
      }
      if (seg.type === 'bold') {
        return (
          <strong key={idx} className="font-semibold">
            <InlineSegmentList segments={seg.children} />
          </strong>
        );
      }
      if (seg.type === 'italic') {
        return (
          <em key={idx} className="italic">
            <InlineSegmentList segments={seg.children} />
          </em>
        );
      }
      if (seg.type === 'strike') {
        return (
          <del key={idx} className="line-through opacity-75">
            <InlineSegmentList segments={seg.children} />
          </del>
        );
      }
      if (seg.type === 'code') {
        return (
          <code
            key={idx}
            className="px-1 py-0.5 rounded border font-mono-code text-[11px]"
            style={{
              backgroundColor: 'var(--hce-surface)',
              borderColor: 'var(--hce-border)',
              color: 'var(--hce-accent)',
            }}
          >
            {seg.text}
          </code>
        );
      }
      if (seg.type === 'math_inline') {
        const html = renderLatexToSafeHtml(seg.tex, false);
        return html ? (
          <span
            key={idx}
            data-testid="rich-latex-inline"
            className="inline-block align-middle mx-0.5"
            // KaTeX runs with trust:false and produces strict sanitized math markup
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <code key={idx} className="font-mono-code text-[11px]">
            ${seg.tex}$
          </code>
        );
      }
      return (
        <a
          key={idx}
          href={seg.href}
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:opacity-80"
          style={{ color: 'var(--hce-accent)' }}
        >
          {seg.label}
        </a>
      );
    })}
  </>
);

const InlineText: React.FC<{ text: string }> = ({ text }) => {
  const segments = useMemo(() => parseInlineMarkdown(text), [text]);
  return <InlineSegmentList segments={segments} />;
};

const SyntaxCodeCard: React.FC<{
  language: string;
  content: string;
  CopyButton: RichMessageContentProps['CopyButton'];
}> = ({ language, content, CopyButton }) => {
  const lines = useMemo(() => content.split('\n'), [content]);

  return (
    <div
      data-testid="rich-code-block"
      className="rounded border overflow-hidden"
      style={{
        borderColor: 'var(--hce-border)',
        backgroundColor: 'var(--hce-surface)',
      }}
    >
      <div
        className="px-2.5 py-1 border-b flex items-center justify-between gap-2 text-[10px]"
        style={{
          borderColor: 'var(--hce-border)',
          backgroundColor: 'var(--hce-chrome)',
          color: 'var(--hce-text-muted)',
        }}
      >
        <span className="font-mono-code uppercase tracking-wide">{getFenceBlockLabel(language)}</span>
        <CopyButton
          text={content}
          label="Copy"
          title="Copy code / prompt"
          ariaLabel="Copy generated prompt or code block"
          testId="copy-prompt-block"
        />
      </div>
      <pre
        dir="auto"
        className="p-2.5 text-[11px] font-mono-code whitespace-pre-wrap break-words overflow-x-auto leading-relaxed m-0"
      >
        {lines.map((line, lineIdx) => (
          <div key={lineIdx} className="min-h-[16px]">
            {tokenizeCodeLine(line, language).map((tok, tokIdx) => (
              <span key={tokIdx} style={{ color: TOKEN_COLORS[tok.kind] }}>
                {tok.text}
              </span>
            ))}
          </div>
        ))}
      </pre>
    </div>
  );
};

const SvgPreviewCard: React.FC<{
  raw: string;
  sanitized: string;
  CopyButton: RichMessageContentProps['CopyButton'];
}> = ({ raw, sanitized, CopyButton }) => {
  const [viewMode, setViewMode] = useState<'preview' | 'source'>('preview');

  return (
    <div
      data-testid="rich-svg-block"
      className="rounded border overflow-hidden"
      style={{
        borderColor: 'var(--hce-border)',
        backgroundColor: 'var(--hce-surface)',
      }}
    >
      <div
        className="px-2.5 py-1 border-b flex items-center justify-between gap-2 text-[10px]"
        style={{
          borderColor: 'var(--hce-border)',
          backgroundColor: 'var(--hce-chrome)',
          color: 'var(--hce-text-muted)',
        }}
      >
        <span className="font-mono-code uppercase tracking-wide">SVG Vector Graphic</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setViewMode((v) => (v === 'preview' ? 'source' : 'preview'))}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] hover:bg-[var(--hce-surface-hover)]"
            style={{
              borderColor: 'var(--hce-border)',
              color: 'var(--hce-text-muted)',
              backgroundColor: 'var(--hce-surface)',
            }}
          >
            {viewMode === 'preview' ? <Code2 className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
            <span>{viewMode === 'preview' ? 'Source' : 'Preview'}</span>
          </button>
          <CopyButton
            text={raw}
            label="Copy"
            title="Copy SVG markup"
            ariaLabel="Copy SVG markup"
            testId="copy-svg-block"
          />
        </div>
      </div>

      {viewMode === 'preview' ? (
        <div
          className="p-3 flex items-center justify-center overflow-auto max-h-80 [&_svg]:max-w-full [&_svg]:h-auto"
          style={{
            backgroundImage:
              'radial-gradient(rgba(139, 148, 158, 0.16) 1px, transparent 1px)',
            backgroundSize: '12px 12px',
          }}
          // Sanitized through allowlist SVG parser (no script, foreignObject, on*, or external URLs)
          dangerouslySetInnerHTML={{ __html: sanitized }}
        />
      ) : (
        <pre
          dir="ltr"
          className="p-2.5 text-[11px] font-mono-code whitespace-pre-wrap break-words overflow-x-auto leading-relaxed m-0"
          style={{ color: 'var(--hce-text)' }}
        >
          {raw}
        </pre>
      )}
    </div>
  );
};

export const RichMessageContent: React.FC<RichMessageContentProps> = ({ content, CopyButton }) => {
  const blocks: RichBlock[] = useMemo(() => parseRichAgentMessage(content), [content]);

  return (
    <div className="space-y-2.5 text-xs leading-relaxed break-words">
      {blocks.map((block, idx) => {
        if (block.type === 'heading') {
          const sizeCls =
            block.level === 1
              ? 'text-sm font-bold'
              : block.level === 2
                ? 'text-[13px] font-semibold'
                : 'text-xs font-semibold';
          return (
            <div key={idx} className={sizeCls} style={{ color: 'var(--hce-text)' }}>
              <InlineText text={block.text} />
            </div>
          );
        }

        if (block.type === 'paragraph') {
          return (
            <p key={idx} className="whitespace-pre-wrap break-words m-0">
              <InlineText text={block.text} />
            </p>
          );
        }

        if (block.type === 'code') {
          return (
            <SyntaxCodeCard
              key={idx}
              language={block.language}
              content={block.content}
              CopyButton={CopyButton}
            />
          );
        }

        if (block.type === 'svg') {
          return (
            <SvgPreviewCard
              key={idx}
              raw={block.raw}
              sanitized={block.sanitized}
              CopyButton={CopyButton}
            />
          );
        }

        if (block.type === 'math_display') {
          const html = renderLatexToSafeHtml(block.tex, true);
          return html ? (
            <div
              key={idx}
              data-testid="rich-latex-display"
              className="px-2.5 py-2 rounded border overflow-x-auto text-center"
              style={{
                borderColor: 'var(--hce-border)',
                backgroundColor: 'var(--hce-surface)',
              }}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            <pre
              key={idx}
              className="p-2 rounded border font-mono-code text-[11px] overflow-x-auto"
              style={{ borderColor: 'var(--hce-border)', backgroundColor: 'var(--hce-surface)' }}
            >
              {block.tex}
            </pre>
          );
        }

        if (block.type === 'hr') {
          return <hr key={idx} className="border-0 border-t my-1" style={{ borderColor: 'var(--hce-border)' }} />;
        }

        if (block.type === 'blockquote') {
          return (
            <blockquote
              key={idx}
              className="px-2.5 py-1.5 rounded border text-xs space-y-1 m-0"
              style={{
                borderColor: 'var(--hce-border)',
                backgroundColor: 'var(--hce-surface)',
                color: 'var(--hce-text-muted)',
              }}
            >
              {block.lines.map((line, lIdx) => (
                <div key={lIdx}>
                  <InlineText text={line} />
                </div>
              ))}
            </blockquote>
          );
        }

        if (block.type === 'list') {
          const ListTag = block.ordered ? 'ol' : 'ul';
          return (
            <ListTag
              key={idx}
              className={`space-y-1 pl-4 m-0 ${block.ordered ? 'list-decimal' : 'list-disc'}`}
            >
              {block.items.map((item, itemIdx) => (
                <li
                  key={itemIdx}
                  className={item.checked !== undefined ? 'list-none -ml-4 flex items-start gap-1.5' : ''}
                >
                  {item.checked !== undefined &&
                    (item.checked ? (
                      <Check
                        className="w-3.5 h-3.5 shrink-0 mt-0.5"
                        style={{ color: 'var(--hce-success)' }}
                      />
                    ) : (
                      <Square
                        className="w-3.5 h-3.5 shrink-0 mt-0.5 opacity-60"
                        style={{ color: 'var(--hce-text-muted)' }}
                      />
                    ))}
                  <span>
                    <InlineText text={item.text} />
                  </span>
                </li>
              ))}
            </ListTag>
          );
        }

        if (block.type === 'table') {
          return (
            <div
              key={idx}
              className="rounded border overflow-x-auto"
              style={{ borderColor: 'var(--hce-border)' }}
            >
              <table className="w-full border-collapse text-[11px]">
                <thead>
                  <tr style={{ backgroundColor: 'var(--hce-chrome)' }}>
                    {block.headers.map((h, hIdx) => (
                      <th
                        key={hIdx}
                        className="px-2 py-1.5 font-semibold border-b text-left"
                        style={{
                          borderColor: 'var(--hce-border)',
                          textAlign: block.alignments[hIdx] ?? 'left',
                        }}
                      >
                        <InlineText text={h} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr
                      key={rIdx}
                      style={{
                        backgroundColor: rIdx % 2 === 1 ? 'var(--hce-surface)' : 'transparent',
                      }}
                    >
                      {block.headers.map((_, cIdx) => (
                        <td
                          key={cIdx}
                          className="px-2 py-1 border-b font-mono-code"
                          style={{
                            borderColor: 'var(--hce-border)',
                            textAlign: block.alignments[cIdx] ?? 'left',
                          }}
                        >
                          <InlineText text={row[cIdx] ?? ''} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        return null;
      })}
    </div>
  );
};
