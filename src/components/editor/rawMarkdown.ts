import { Mark, mergeAttributes, Node, type MarkdownTokenizer } from '@tiptap/core'

/*
┌─ components/editor ─────────────────────────────
│  Markdown the editor cannot draw, kept word for word (LFW-93, LFW-94)
├─ out ───────────────────────────────────────────
│      MarkdownTable      a GFM table: drawn as a table, saved as written
│      MarkdownHtml       a block of raw HTML (or an HTML comment): shown as its source, saved as written
│      MarkdownFootnote   a footnote's text (`[^1]: …`): shown as its source, saved as written
│      MarkdownSource     inline HTML tags and footnote references: text that is saved unescaped
│      tableCells         the cells of a Markdown table's rows, for drawing it
├─ example ───────────────────────────────────────
│      | a | b |\n| - | - |\n| 1 | 2 |   ⇄   the same text, drawn as a 2-column table
*/
// The Markdown parser drops a token no extension claims: a table vanished on
// load, and the first keystroke anywhere in the document saved the body back
// without it. These nodes claim those tokens and hold the original Markdown in
// an attribute, so a save writes back exactly what was read. They are atoms:
// they can be selected and deleted as one unit, never edited inside, so
// nothing in them can be changed by accident. Editing them means editing the
// Markdown somewhere else (the API, the Mac app).

function rawBlock(name: string, token: string, draw: (markdown: string) => HTMLElement, tokenizer?: MarkdownTokenizer) {
    return Node.create({
        name,
        group: 'block',
        atom: true,
        selectable: true,
        draggable: false,
        markdownTokenName: token,
        ...(tokenizer && { markdownTokenizer: tokenizer }),

        addAttributes() {
            return { markdown: { default: '', rendered: false } }
        },

        parseHTML() {
            return [{ tag: `div[data-raw-markdown="${name}"]`, getAttrs: (el) => ({ markdown: el.getAttribute('data-markdown') ?? '' }) }]
        },

        renderHTML({ node, HTMLAttributes }) {
            return [
                'div',
                mergeAttributes(HTMLAttributes, { 'data-raw-markdown': name, 'data-markdown': node.attrs.markdown, class: 'md-raw' }),
                node.attrs.markdown as string,
            ]
        },

        parseMarkdown: (tok) => {
            // Inline HTML is not a block; the parser keeps handling it as before.
            if (token === 'html' && !tok.block) return []
            const markdown = String(tok.raw ?? '').replace(/\s+$/, '')
            if (!markdown) return []
            return { type: name, attrs: { markdown } }
        },

        renderMarkdown: (node) => String(node.attrs?.markdown ?? ''),

        renderText({ node }) {
            return node.attrs.markdown as string
        },

        addNodeView() {
            return ({ node }) => {
                const dom = document.createElement('div')
                dom.className = 'md-raw'
                dom.dataset.rawMarkdown = name
                dom.contentEditable = 'false'
                dom.append(draw(node.attrs.markdown as string))
                return { dom }
            }
        },
    })
}

/** Splits one table row on its unescaped pipes, without the outer ones. */
function splitRow(line: string): string[] {
    const cells: string[] = []
    let cell = ''
    const text = line.trim().replace(/^\|/, '')
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i]
        if (ch === '\\' && text[i + 1] === '|') {
            cell += '|'
            i += 1
        } else if (ch === '|') {
            cells.push(cell.trim())
            cell = ''
        } else cell += ch
    }
    if (cell.trim() !== '' || !text.endsWith('|')) cells.push(cell.trim())
    return cells
}

/** The header row, then the body rows, as plain cell text. The delimiter row
 *  (`| --- | :-: |`) is left out. */
export function tableCells(markdown: string): string[][] {
    const lines = markdown.split('\n').filter((line) => line.trim() !== '')
    return lines.filter((_, i) => i !== 1).map(splitRow)
}

function drawTable(markdown: string): HTMLElement {
    const table = document.createElement('table')
    const [header = [], ...body] = tableCells(markdown)
    const head = table.createTHead().insertRow()
    for (const text of header) {
        const th = document.createElement('th')
        th.textContent = text
        head.append(th)
    }
    const tbody = table.createTBody()
    for (const row of body) {
        const tr = tbody.insertRow()
        for (let i = 0; i < Math.max(header.length, row.length); i += 1) tr.insertCell().textContent = row[i] ?? ''
    }
    return table
}

function drawSource(markdown: string): HTMLElement {
    const pre = document.createElement('pre')
    pre.textContent = markdown
    return pre
}

export const MarkdownTable = rawBlock('markdownTable', 'table', drawTable)
export const MarkdownHtml = rawBlock('markdownHtml', 'html', drawSource)

// A footnote's text runs to the next blank line, and on over indented
// paragraphs. Footnotes on consecutive lines are kept as one block: as blocks of
// their own they would be saved with a blank line between them.
const FOOTNOTE = /^ {0,3}\[\^[^\]\s]+\]:.*(?:\n[^\S\n]*\S.*)*(?:\n(?:[^\S\n]*\n)+(?: {4}|\t)[^\S\n]*\S.*(?:\n[^\S\n]*\S.*)*)*/

export const MarkdownFootnote = rawBlock('markdownFootnote', 'markdownFootnote', drawSource, {
    name: 'markdownFootnote',
    level: 'block',
    // Never cuts a paragraph short: right under text it is kept as inline text.
    start: () => -1,
    tokenize: (src) => {
        const raw = FOOTNOTE.exec(src)?.[0]
        return raw ? { type: 'markdownFootnote', raw } : undefined
    },
})

// An HTML comment, a closing tag or an opening tag; or a footnote reference.
const TAG = /<!--[\s\S]*?-->|<\/[a-z][\w:-]*\s*>|<[a-z][\w-]*(?:\s+[a-z:_][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/
const SOURCE = new RegExp(`${TAG.source}|\\[\\^[^\\]\\s]+\\](?!\\()`, 'i')
const AT_SOURCE = new RegExp(`^(?:${SOURCE.source})`, 'i')
// Formatting the editor does draw, and writes itself where `*` would be
// ambiguous: a bare pair of these tags with no other tag inside.
const DRAWN = 'strong|b|em|i|s|del|strike|code'
const DRAWN_PAIR = new RegExp(`^<(${DRAWN})>(?:[^<]|</?(?:${DRAWN})>)*?</\\1>`, 'i')
const DRAWN_CLOSE = new RegExp(`^</(${DRAWN})>$`, 'i')

/** Inline source the editor cannot draw: it stays text, as written, and the
 *  mark keeps the save from escaping it. `code` is what turns the escaping
 *  (and typing shortcuts such as `*…*`) off; it does not change the look. */
export const MarkdownSource = Mark.create({
    name: 'markdownSource',
    code: true,
    inclusive: false,

    parseHTML() {
        return [{ tag: 'span[data-markdown-source]' }]
    },

    renderHTML() {
        return ['span', { 'data-markdown-source': '' }, 0]
    },

    markdownTokenizer: {
        name: 'markdownSource',
        level: 'inline',
        start: (src) => src.search(SOURCE),
        tokenize: (src, before) => {
            const raw = AT_SOURCE.exec(src)?.[0]
            if (!raw || DRAWN_PAIR.test(src)) return undefined
            // A line break the editor draws; the token's text is kept with it.
            if (/^<br\s*\/?>$/i.test(raw)) return { type: 'br', raw }
            // The end of a drawn pair, whose start was left to the parser above.
            const closes = DRAWN_CLOSE.exec(raw)?.[1].toLowerCase()
            if (closes) {
                const tags = before.filter((t) => t.type === 'html').map((t) => String(t.raw).toLowerCase())
                if (tags.lastIndexOf(`<${closes}>`) > tags.lastIndexOf(`</${closes}>`)) return undefined
            }
            return { type: 'markdownSource', raw }
        },
    },

    parseMarkdown: (token, helpers) => helpers.applyMark('markdownSource', [helpers.createTextNode(String(token.raw ?? ''))]),
})
