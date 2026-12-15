import type { IconName } from '@/components/ui/icons/Icon'

import type { PieceKind } from './layout'

/*
┌─ dashboard ─────────────────────────────────────
│  the Swift app's SF Symbol names, drawn with this app's own icons
├─ out ───────────────────────────────────────────
│      projectIcon(symbol)   the icon a box wears; a name this version does not know draws as a folder
│      KIND_ICONS            each kind of piece's icon
*/
// A box stores the symbol by the name the server checks it against (an SF Symbol name,
// because the Swift app came first). The web draws the nearest coolicon, or one drawn in
// that set's style where it has none (icons/paths.ts, the end of the list).

const BY_SYMBOL: Record<string, IconName> = {
    'folder.fill': 'folder',
    'water.waves': 'waves',
    'dumbbell.fill': 'dumbbell',
    macwindow: 'window',
    'rectangle.split.2x1.fill': 'columns',
    'camera.macro': 'flower',
    'lock.fill': 'lock',
    'graduationcap.fill': 'graduation',
    'person.2.fill': 'users',
    'gamecontroller.fill': 'gamepad',
    'book.fill': 'book',
    'hammer.fill': 'hammer',
    'paintbrush.fill': 'brush',
    globe: 'globe',
    'cart.fill': 'cart',
    'heart.fill': 'heart',
    'bolt.fill': 'bolt',
    'leaf.fill': 'leaf',
    'music.note': 'music',
    'camera.fill': 'camera',
    'chart.bar.fill': 'chart-bar',
    'terminal.fill': 'terminal',
    'house.fill': 'home',
    'star.fill': 'star',
}

/** The words for an icon in the picker, for a screen reader. */
export const ICON_WORDS: Record<string, string> = {
    'folder.fill': 'Folder',
    'water.waves': 'Waves',
    'dumbbell.fill': 'Dumbbell',
    macwindow: 'Window',
    'rectangle.split.2x1.fill': 'Columns',
    'camera.macro': 'Flower',
    'lock.fill': 'Lock',
    'graduationcap.fill': 'Graduation cap',
    'person.2.fill': 'People',
    'gamecontroller.fill': 'Game controller',
    'book.fill': 'Book',
    'hammer.fill': 'Hammer',
    'paintbrush.fill': 'Paintbrush',
    globe: 'Globe',
    'cart.fill': 'Cart',
    'heart.fill': 'Heart',
    'bolt.fill': 'Lightning',
    'leaf.fill': 'Leaf',
    'music.note': 'Music',
    'camera.fill': 'Camera',
    'chart.bar.fill': 'Chart',
    'terminal.fill': 'Terminal',
    'house.fill': 'House',
    'star.fill': 'Star',
}

export function projectIcon(symbol: string): IconName {
    return BY_SYMBOL[symbol] ?? 'folder'
}

export const KIND_ICONS: Record<PieceKind, IconName> = {
    count: 'hash',
    list: 'list',
    milestone: 'milestone',
    progress: 'chart-bar',
    pin: 'pin',
}
