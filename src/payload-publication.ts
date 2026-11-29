// SPDX-License-Identifier: MPL-2.0
import type {createProjectPayloadCodec, PayloadEntry, PayloadItem, PayloadStorageOptions} from './project-payloads.js';

export type PublishedPayloadFormat = 'remote-cacheable' | 'remote-non-cacheable';
export interface PayloadPublicationItem {
    readonly id: string;
    readonly label: string;
    readonly kind: PayloadItem['kind'];
    readonly path: string;
    readonly sha256: string;
    readonly size: number;
}
export interface PayloadPublicationFile {
    readonly path: string;
    readonly sha256: string;
    readonly bytes: Uint8Array;
}
export interface PayloadPublicationPlan {
    readonly items: readonly PayloadPublicationItem[];
    /** Each read returns fresh bytes: a publisher cannot change the verification snapshot. */
    readonly files: readonly PayloadPublicationFile[];
    verify(baseURL: string, format: PublishedPayloadFormat, options?: PayloadStorageOptions): Promise<void>;
    /** A detached copy, available only after every selected URL has passed verification. */
    verifiedEntries(): Map<string, PayloadEntry>;
    invalidateVerification(): void;
}
const failure = (message: string) => Object.assign(new Error(message), {code: 'INVALID_PAYLOAD_PUBLICATION'});

/** Prepare bytes for any publisher. GitHub, credentials, project mutation and storage are host concerns. */
export async function preparePayloadPublication(codec: ReturnType<typeof createProjectPayloadCodec>,
    available: ReadonlyMap<string, PayloadItem>, ids: readonly string[], signal?: AbortSignal): Promise<PayloadPublicationPlan> {
    signal?.throwIfAborted();
    if (!ids.length || new Set(ids).size !== ids.length) throw failure('Select distinct project data items to publish.');
    // Copy before the first await, including assets whose VM storage permits in-place edits.
    const snapshot = new Map(ids.map(id => {
        const item = available.get(id);
        if (!item) throw failure('A selected project data item is unavailable.');
        return [id, {...item, bytes: item.bytes.slice()}] as const;
    }));
    // Reuse the codec's entry-count and byte limits without fetching anything.
    await codec.configurePayloads(snapshot, new Map(ids.map(id => [id, {format: 'embedded-file' as const}])));
    const items: PayloadPublicationItem[] = [];
    const files = new Map<string, PayloadPublicationFile>();
    for (const [id, item] of snapshot) {
        signal?.throwIfAborted();
        const sha256 = await codec.digest(item.bytes);
        const extension = /\.([a-z0-9]{1,8})$/iu.exec(item.key)?.[1]?.toLowerCase() ?? (item.kind === 'source' ? 'txt' : 'bin');
        const path = `tw-plus-assets/${sha256}.${extension}`;
        files.set(path, {path, sha256, bytes: item.bytes});
        items.push(Object.freeze({id, label: item.label, kind: item.kind, path, sha256, size: item.bytes.length}));
    }
    signal?.throwIfAborted();
    let generation = 0;
    let verified: Map<string, PayloadEntry> | undefined;
    return Object.freeze({
        items: Object.freeze(items),
        get files() { return [...files.values()].map(file => ({...file, bytes: file.bytes.slice()})); },
        async verify(baseURL: string, format: PublishedPayloadFormat, options: PayloadStorageOptions = {}) {
            const expected = ++generation;
            verified = undefined;
            if (format !== 'remote-cacheable' && format !== 'remote-non-cacheable') throw failure('Choose a remote storage format.');
            let base: URL;
            try { base = new URL(baseURL); } catch { throw failure('Enter the public HTTPS site address.'); }
            if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash ||
                !base.pathname.endsWith('/')) throw failure('Use an HTTPS site address ending in /, without credentials, a query or a fragment.');
            const entries = await codec.configurePayloads(snapshot, new Map(items.map(item =>
                [item.id, {format, url: new URL(item.path, base).href}])), options);
            options.signal?.throwIfAborted();
            if (expected !== generation) throw failure('The publication verification was replaced or cancelled.');
            verified = entries;
        },
        verifiedEntries() {
            if (!verified) throw failure('Verify the published files before changing project formats.');
            return new Map([...verified].map(([id, entry]) => [id, {...entry, ...entry.bytes && {bytes: entry.bytes.slice()}}]));
        },
        invalidateVerification() { generation++; verified = undefined; }
    });
}
