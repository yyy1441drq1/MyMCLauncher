/**
 * Safe, zero-dependency Markdown & Mojang HTML renderer for Discover Detail Views.
 * Uses DOMParser whitelist sanitization so untrusted Modrinth READMEs and Mojang
 * patch notes render cleanly without any XSS risk.
 */

const ALLOWED_TAGS = new Set([
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'P', 'BR', 'HR', 'BLOCKQUOTE', 'PRE', 'CODE',
  'UL', 'OL', 'LI',
  'STRONG', 'B', 'EM', 'I', 'DEL', 'S', 'SUB', 'SUP',
  'A', 'IMG',
  'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD',
  'DETAILS', 'SUMMARY', 'DIV', 'SPAN',
])

function isSafeHttpUrl(raw: string | null | undefined): string {
  const s = (raw || '').trim()
  if (!s) return ''
  try {
    const u = new URL(s)
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.href
  } catch {
    // ignore invalid URLs
  }
  return ''
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderInlineMarkdown(raw: string): string {
  // Preserve inline code spans first so inner markdown chars aren't touched
  const codeSpans: string[] = []
  let s = raw.replace(/`([^`\n]+)`/g, (_, code: string) => {
    const idx = codeSpans.push(`<code>${escapeHtml(code)}</code>`) - 1
    return `\u0000CODE${idx}\u0000`
  })

  // Preserve safe inline HTML tags that Modrinth READMEs commonly mix into Markdown
  const htmlTokens: string[] = []
  s = s.replace(/<\/?(?:a|img|br|strong|b|em|i|code|sub|sup|del|s|details|summary)(?:\s[^>]*)?>/gi, (tag) => {
    const idx = htmlTokens.push(tag) - 1
    return `\u0000HTML${idx}\u0000`
  })

  s = escapeHtml(s)

  // Images: ![alt](url)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, alt: string, url: string) => {
    const safe = isSafeHttpUrl(url)
    return safe ? `<img src="${escapeHtml(safe)}" alt="${alt}" loading="lazy" />` : ''
  })

  // Links: [text](url)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, label: string, url: string) => {
    const safe = isSafeHttpUrl(url)
    return safe ? `<a href="${escapeHtml(safe)}" data-ext-url="${escapeHtml(safe)}">${label}</a>` : label
  })

  // Bold, italic, strikethrough
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
  s = s.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>')
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')

  // Restore inline HTML & code spans
  s = s.replace(/\u0000HTML(\d+)\u0000/g, (_, i: string) => htmlTokens[Number(i)] || '')
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, i: string) => codeSpans[Number(i)] || '')
  return s
}

function markdownToRawHtml(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    // Fenced code blocks
    if (trimmed.startsWith('```')) {
      const buf: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        buf.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      out.push(`<pre><code>${escapeHtml(buf.join('\n'))}</code></pre>`)
      continue
    }

    // Pass-through safe block HTML lines (e.g. <details>, <summary>, </details>, <table>, <p>, <img...>)
    if (/^<\/?(?:details|summary|table|thead|tbody|tr|th|td|div|p|h[1-6]|ul|ol|li|blockquote|img|center|br)\b/i.test(trimmed)) {
      out.push(trimmed)
      i++
      continue
    }

    // Headings
    const hMatch = /^(#{1,4})\s+(.+?)\s*#*$/.exec(trimmed)
    if (hMatch) {
      const level = Math.min(4, Math.max(2, hMatch[1].length + 1))
      out.push(`<h${level}>${renderInlineMarkdown(hMatch[2])}</h${level}>`)
      i++
      continue
    }

    // Horizontal rules — ignore visual line per Clean Flat Pixel zero-divider rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      i++
      continue
    }

    // Blockquotes
    if (trimmed.startsWith('>')) {
      const qLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i++
      }
      out.push(`<blockquote><p>${renderInlineMarkdown(qLines.join(' '))}</p></blockquote>`)
      continue
    }

    // GFM Tables
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1].trim())
    ) {
      const splitRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim())
      const headers = splitRow(trimmed)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(splitRow(lines[i]))
        i++
      }
      const th = headers.map((h) => `<th>${renderInlineMarkdown(h)}</th>`).join('')
      const trs = rows
        .map((r) => `<tr>${headers.map((_, ci) => `<td>${renderInlineMarkdown(r[ci] || '')}</td>`).join('')}</tr>`)
        .join('')
      out.push(`<table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`)
      continue
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMarkdown(lines[i].trim().replace(/^[-*+]\s+/, ''))}</li>`)
        i++
      }
      out.push(`<ul>${items.join('')}</ul>`)
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMarkdown(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`)
        i++
      }
      out.push(`<ol>${items.join('')}</ol>`)
      continue
    }

    // Regular paragraph (merge consecutive plain lines)
    const pLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(?:#{1,4}\s|```|>|[-*+]\s|\d+\.\s|<\/?(?:details|summary|table|div|p|h[1-6]|ul|ol|li|blockquote)\b)/i.test(
        lines[i].trim(),
      )
    ) {
      pLines.push(lines[i].trim())
      i++
    }
    if (pLines.length) {
      out.push(`<p>${renderInlineMarkdown(pLines.join(' '))}</p>`)
    } else {
      i++
    }
  }

  return out.join('\n')
}

function sanitizeDomNode(node: Node, doc: Document): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return doc.createTextNode(node.textContent || '')
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null

  const el = node as Element
  let tag = el.tagName.toUpperCase()
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED' || tag === 'SVG') {
    return null
  }
  if (tag === 'HR') return null
  if (tag === 'CENTER') tag = 'DIV'
  if (tag === 'H1') tag = 'H2'

  if (!ALLOWED_TAGS.has(tag)) {
    const frag = doc.createDocumentFragment()
    for (const child of Array.from(el.childNodes)) {
      const clean = sanitizeDomNode(child, doc)
      if (clean) frag.appendChild(clean)
    }
    return frag
  }

  const out = doc.createElement(tag.toLowerCase())

  if (tag === 'A') {
    const safe = isSafeHttpUrl(el.getAttribute('href'))
    if (safe) {
      out.setAttribute('href', safe)
      out.setAttribute('data-ext-url', safe)
      out.setAttribute('rel', 'noopener noreferrer')
    }
  } else if (tag === 'IMG') {
    const safe = isSafeHttpUrl(el.getAttribute('src'))
    if (!safe) return null
    out.setAttribute('src', safe)
    out.setAttribute('alt', el.getAttribute('alt') || '')
    out.setAttribute('loading', 'lazy')
  }

  for (const child of Array.from(el.childNodes)) {
    const clean = sanitizeDomNode(child, doc)
    if (clean) out.appendChild(clean)
  }

  // Drop empty paragraphs/links left behind after filtering unsafe badges/tags
  if ((tag === 'P' || tag === 'DIV') && !out.textContent?.trim() && !out.querySelector('img')) {
    return null
  }
  return out
}

export function sanitizeHtmlFragment(rawHtml: string): string {
  if (!rawHtml.trim()) return ''
  const parser = new DOMParser()
  const parsed = parser.parseFromString(rawHtml, 'text/html')
  const outDoc = document.implementation.createHTMLDocument('')
  const container = outDoc.createElement('div')
  for (const child of Array.from(parsed.body.childNodes)) {
    const clean = sanitizeDomNode(child, outDoc)
    if (clean) container.appendChild(clean)
  }
  return container.innerHTML
}

export function renderSafeMarkdown(md: string): string {
  if (!md.trim()) return ''
  return sanitizeHtmlFragment(markdownToRawHtml(md))
}

export function renderPatchNotesHtml(rawHtml: string): string {
  if (!rawHtml.trim()) return ''
  const clean = sanitizeHtmlFragment(rawHtml)
  // Style Mojang MC-123456 bug issue IDs inside list items cleanly
  return clean.replace(/\b(MC-\d{3,7})\b/g, '<span class="mc-bug-code">$1</span>')
}
