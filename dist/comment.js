// CI reports on a PR share one comment. Each report owns a named section between
// `<!-- section:<name> -->` markers, and a job replaces only its own, so a push edits
// the comment rather than adding another, and a job that didn't run leaves its last
// section in place.
//
// Jobs finish independently, and GitHub has no conditional write for comments: two
// jobs that read the comment at the same moment would each write it back without the
// other's section. So after writing, a job waits, reads the comment again and, if its
// section isn't there as written, writes it again. Two jobs that each create the
// comment at once keep the older one: the other job moves its section there and
// deletes the copy it made.
export const DEFAULT_MARKER = "<!-- state-of-the-pr -->";
const ATTEMPTS = 4;
const SECTION_NAME = /^[\w-]+$/;
/** Throws unless `name` can sit in a section marker. */
export function assertSectionName(name) {
    if (!SECTION_NAME.test(name)) {
        throw new Error(`A section name may use letters, digits, "_" and "-" only, not "${name}".`);
    }
}
/**
 * Whether CI wrote this comment, opening with `marker`. Only those are ours to edit or
 * delete: a person quoting a marker in a comment (a review, say) must keep their comment.
 */
export const postedByCI = (comment, marker) => comment.user?.type === "Bot" &&
    (comment.body ?? "").trimStart().startsWith(marker);
const sectionPattern = () => /<!-- section:([\w-]+) -->\n([\s\S]*?)\n<!-- \/section:\1 -->/g;
function normalize(text) {
    return text.replace(/\r\n/g, "\n").trim();
}
/** Every section in a comment body, by name, in the order they appear. */
export function readSections(body) {
    const sections = new Map();
    for (const [, name, content] of normalize(body ?? "").matchAll(sectionPattern())) {
        sections.set(name, content);
    }
    return sections;
}
/**
 * `body` with section `name` set to `content`. Text outside the markers, and sections
 * listed in `remove`, are dropped.
 */
export function withSection(body, name, content, { marker, order, remove }) {
    const sections = readSections(body);
    sections.set(name, normalize(content));
    for (const gone of remove)
        if (gone !== name)
            sections.delete(gone);
    const names = [
        ...order.filter((section) => sections.has(section)),
        ...[...sections.keys()].filter((section) => !order.includes(section)),
    ];
    return [
        marker,
        ...names.map((section) => `<!-- section:${section} -->\n${sections.get(section)}\n<!-- /section:${section} -->`),
    ].join("\n\n");
}
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * Sets section `name` of the PR's shared comment, creating the comment if the PR has
 * none. Comments CI posted that open with one of `replaces` are deleted first.
 */
export async function postSection(github, { owner, repo, prNumber }, name, content, layout, { sleep = defaultSleep, warn = console.warn, } = {}) {
    assertSectionName(name);
    const base = `/repos/${owner}/${repo}`;
    const listComments = () => github.paginate(`${base}/issues/${prNumber}/comments?per_page=100`);
    const remove = (id) => github.request("DELETE", `${base}/issues/comments/${id}`);
    /** The oldest comment carrying the marker: the one every job writes to. */
    const canonical = (comments) => comments
        .filter((comment) => postedByCI(comment, layout.marker))
        .sort((a, z) => a.id - z.id)[0];
    let comments = await listComments();
    for (const comment of comments) {
        if (!(layout.replaces ?? []).some((marker) => postedByCI(comment, marker)))
            continue;
        try {
            await remove(comment.id);
        }
        catch (err) {
            warn(`Could not delete the old comment ${comment.id}: ${err.message}`);
        }
    }
    const wanted = normalize(content);
    let created;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        const existing = canonical(comments);
        if (existing) {
            await github.request("PATCH", `${base}/issues/comments/${existing.id}`, {
                body: withSection(existing.body, name, wanted, layout),
            });
            if (created !== undefined && created !== existing.id) {
                await remove(created);
                created = undefined;
            }
        }
        else {
            const data = await github.request("POST", `${base}/issues/${prNumber}/comments`, {
                body: withSection(undefined, name, wanted, layout),
            });
            created = data.id;
        }
        // Long enough for another job's read-then-write to land, staggered so two jobs
        // that collided don't collide again.
        await sleep(3000 + Math.random() * 4000);
        comments = await listComments();
        const current = canonical(comments);
        if (current && readSections(current.body).get(name) === wanted) {
            return {
                id: current.id,
                url: current.html_url ??
                    `https://github.com/${owner}/${repo}/pull/${prNumber}#issuecomment-${current.id}`,
            };
        }
    }
    throw new Error(`another job kept overwriting the ${name} section`);
}
