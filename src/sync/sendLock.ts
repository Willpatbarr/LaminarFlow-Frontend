// One tab sends at a time (LFW-87). Every tab of the account runs its own engine
// over the same outbox, so without this each of them sends every entry. The
// engine holds the lock from choosing an entry until its answer is stored.

export type SendLock = {
    /** Takes the lock if nobody has it. Resolves with what lets go of it, or null. */
    take(): Promise<(() => void) | null>
    /** Resolves once whoever has the lock has let go of it. */
    freed(): Promise<void>
}

/** Shared by every tab that names the same lock. The browser lets go of it for a
 *  tab that is closed or crashes. */
export function webSendLock(locks: LockManager, name: string): SendLock {
    return {
        take: () =>
            new Promise((resolve, reject) => {
                locks
                    .request(name, { ifAvailable: true }, (lock) => {
                        if (lock) return new Promise<void>((letGo) => resolve(letGo))
                        resolve(null)
                    })
                    .catch(reject)
            }),
        freed: async () => {
            await locks.request(name, () => {})
        },
    }
}
