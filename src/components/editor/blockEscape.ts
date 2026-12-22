import type { JSONContent, MarkdownToken } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'

/*
┌─ components/editor ─────────────────────────────
│  plain text that looks like a heading or list stays text when saved (LFW-66),
│  a line break is saved the way it was written (LFW-94),
│  and a code block's fence is longer than any in its code (LFW-117)
├─ out ───────────────────────────────────────────
│      TextKit            the StarterKit, with a paragraph that saves escaped,
│                         a line break that keeps its form and a code block
│                         that its own code cannot end
│      escapeBlockStarts  a paragraph's Markdown with its block markers escaped
├─ example ───────────────────────────────────────
│      escapeBlockStarts('# not a heading')  →  '\\# not a heading'
│      escapeBlockStarts('1. not a list')    →  '1\\. not a list'
*/
// @tiptap/markdown escapes inline marks (`*`, `_`, `[`…) in text, but not what
// opens a block at the start of a line, so such a paragraph came back from a
// save as a heading or a list.

// What comes before the character to escape, then that character: a heading,
// bullet or rule, or an ordered list item.
const BLOCK_START = /^( {0,3})(?=#{1,6}(?:\s|$)|[-+](?:\s|$)|-{2,}\s*$)|^( {0,3}\d{1,9})(?=[.)](?:\s|$))/
// Under a line of text, a row of `=` makes that line a heading.
const UNDERLINE = /^( {0,3})(?==+\s*$)/
// The selection markers of features/review/anchor.ts are not text: the
// escaping must be the same with them in the line as without.
const MARKERS = /[\uE000\uE001]/g

export function escapeBlockStarts(markdown: string): string {
    return markdown
        .split('\n')
        .map((line, i) => {
            const text = line.replace(MARKERS, '')
            const match = BLOCK_START.exec(text) ?? (i > 0 ? UNDERLINE.exec(text) : null)
            if (!match) return line
            // Where the same character is with the markers left in.
            let at = 0
            while (line.slice(0, at).replace(MARKERS, '').length < match[0].length) at += 1
            return `${line.slice(0, at)}\\${line.slice(at)}`
        })
        .join('\n')
}

/** How many backticks a code block's fence needs beyond the usual three to be
 *  longer than every run of them in its code. */
function extraFence(node: JSONContent): string {
    const code = (node.content ?? []).map((child) => child.text ?? '').join('').replace(MARKERS, '')
    const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length))
    return '`'.repeat(Math.max(0, longest - 2))
}

export const TextKit = StarterKit.extend({
    addExtensions() {
        return (this.parent?.() ?? []).map((extension) => {
            if (extension.name === 'paragraph') {
                return extension.extend({
                    renderMarkdown(node, helpers, context) {
                        return escapeBlockStarts(this.parent?.(node, helpers, context) ?? '')
                    },
                })
            }
            // Always written with three backticks, which a ``` line in the code closed.
            if (extension.name === 'codeBlock') {
                return extension.extend({
                    renderMarkdown(node, helpers, context) {
                        const extra = extraFence(node)
                        return `${extra}${this.parent?.(node, helpers, context) ?? ''}${extra}`
                    },
                })
            }
            // Two spaces, a backslash or `<br>`: all are drawn as the same break.
            if (extension.name === 'hardBreak') {
                return extension.extend({
                    addAttributes() {
                        return { markdown: { default: '  \n', rendered: false } }
                    },
                    parseMarkdown: (token: MarkdownToken) => ({ type: 'hardBreak', attrs: { markdown: token.raw || '  \n' } }),
                    renderMarkdown: (node: JSONContent) => String(node.attrs?.markdown ?? '  \n'),
                })
            }
            return extension
        })
    },
})
