import { useLocation, useParams } from '@solidjs/router'
import { onSettled } from 'solid-js'

import { PageLayout } from '@/components/ui/PageLayout'
import { session } from '@/features/auth'
import { documentById, isLoading } from '@/sync'
import { DocumentList } from '@/features/documents/components/DocumentList'
import { DocumentDetail } from '@/features/documents/components/DocumentDetail'

import { viewer } from './viewer'
import { usePageTitle } from './pageTitle'

// /documents: every document, filterable by project, type and aspect type.
// "New document" makes one locally (works offline) and opens it at once under
// a temporary id.
export function DocumentsPage() {
    usePageTitle(() => 'Documents')
    // Arriving from a document just archived: the button that was pressed went with its
    // page, so the focus starts here rather than nowhere (LKIT-33).
    const location = useLocation<{ focusHeading?: boolean } | undefined>()
    let heading: HTMLHeadingElement | undefined
    onSettled(() => {
        if (location.state?.focusHeading) heading?.focus()
    })
    return (
        <PageLayout
            title={
                <h1 ref={(el) => (heading = el)} class="t-screen-title" tabindex="-1">
                    Documents
                </h1>
            }
        >
            <DocumentList loading={session.status === 'unknown'} />
        </PageLayout>
    )
}

// /documents/:id. The id goes down as a prop that follows the URL.
export function DocumentPage() {
    const params = useParams<{ id: string }>()
    usePageTitle(() => {
        const found = documentById(params.id)
        if (!found) return session.status === 'unknown' || isLoading() ? undefined : 'Document not found'
        return found.title.trim() || 'Untitled document'
    })
    return <DocumentDetail id={params.id} accountId={viewer().accountId} loading={session.status === 'unknown'} />
}
