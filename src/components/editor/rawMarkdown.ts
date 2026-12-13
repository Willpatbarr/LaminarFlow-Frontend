import { mergeAttributes, Node } from '@tiptap/core'

/*
┌─ components/editor ─────────────────────────────
│  Markdown blocks the editor cannot edit, kept word for word (LFW-93)
├─ out ───────────────────────────────────────────
│      MarkdownTable      a GFM table: drawn as a table, saved as written
│      MarkdownHtml       a block of raw HTML (or an HTML comment): shown as its source, saved as written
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

function rawBlock(name: string, token: string, draw: (markdown: string) => HTMLElement) {
    return Node.create({
        name,
        group: 'block',
        atom: true,
        selectable: true,
        draggable: false,
        markdownTokenName: token,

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
