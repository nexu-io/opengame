# Repository size and optional media

Source, template guides, small assets and browser dependencies remain in ordinary Git. README artwork and optional Library previews above 100 KB are served from immutable public R2 URLs and recorded in `repository-media.json`. Large contribution media first uses Git LFS. Automatic publication after merging replaces eligible media and game payloads with verified R2 references. Registered optional media bytes, source credits and their integrity manifests are unchanged.

Local catalog reference images and gallery covers use WebP at their original dimensions. The conversion uses `cwebp -q 85 -m 6 -sharp_yuv`; source links, paths and manifest hashes describe the checked-in WebP files. Each affected template records the encoding in its provenance. Original CMS archives, source-video identities and remote-media locks remain unchanged. For new reference screenshots, prefer WebP and check small text at its intended display size before refreshing the source manifest.

Embedded documentation images must fit GitHub's 5 MB image-proxy limit. Three larger GIFs use smaller display versions while their unchanged originals remain publicly downloadable; see [display encoding and original links](readme/RESOURCES.md#retained-local-collection).

## Clone and run

```sh
git clone --depth 1 https://github.com/nexu-io/opengame.git
cd opengame
git lfs install --local --skip-smudge
npm ci
npm run build:studio
npm start
```

`--depth 1` avoids downloading old history. Omit it when you need the history, or run `git fetch --unshallow` later. A full clone still downloads large ordinary Git objects from old commits. Game Studio keeps catalog metadata (`game.json`), covers (`cover.webp`), the offline Tidebreaker starter in ordinary Git, while the bulk game catalog is pinned by SHA-256 in `templates/game-downloads.json` and downloaded on demand from immutable public R2 bundles (`https://releases.open-design.ai/open-game/games/objects/<sha256>.zip`) into the workspace cache. Remaining in-repo templates with binary assets in Git LFS hydrate on demand when played or remixed (or manually via `git lfs pull --include="templates/games/<game-id>/**" --exclude=""`).

The checked-in `.lfsconfig` excludes LFS downloads by default. Normal clones with Git LFS installed keep pointers until you request the media. Without Git LFS installed, pointers remain ordinary text files. GitHub and local Markdown viewers load registered public README images/GIFs directly, without CMS authentication or an LFS download. Those previews require internet access. Built-in Studio templates and repository catalog source retain their local dependencies. Linked CMS references are not made available offline.

The preview migration removes 134,065,890 bytes from the default working tree. It preserves all catalog entries and their local source assets. The WebP conversion reduces 2,008 local images from 74.2 MB to 23.0 MB without an additional download step. The Git checkout has an advisory target of 128 MiB; it includes every tracked path even when identical files share a Git blob. Exceeding that total reports a warning without blocking contributions or media cleanup. Installed dependencies, optional downloads and old history are separate from this total.

## Download only what you need

Install [Git LFS](https://git-lfs.com/), then initialize it in the checkout:

```sh
git lfs install --local
```

Choose one scope and override the default exclusion explicitly:

```sh
# Reference films for one optional Library Skill.
git lfs pull --include="library/skills/openmotion-design-remix/**" --exclude=""

# Presenter Tech archive and its full preview video.
git lfs pull --include="library/templates/presenter-tech/**" --exclude=""

# Full README reference films; public images/GIFs do not need this.
git lfs pull --include="docs/readme/**" --exclude=""

# Everything needed for complete plugin/platform bundles and resource verification.
git lfs pull --include="docs/readme/**,library/**,examples/**,templates/games/**" --exclude="library/templates/catalog/**"
```

For a contributed catalog template, use the [template-specific pull command](template-repository.md#contribute-media-without-cms-access). LFS objects are fetched from the selected remote; reviewing a fork contribution requires the remote that holds its objects. A pointer is not playable video or an executable archive. Full bundles and Library Skill copying refuse unresolved pointers with a download command. Fetch the selected Motion Design profile before materializing it. Once fetched, those resources retain their existing offline behavior.

## Automatic publication after merging

Contribute source and large assets in the normal PR. Keep small images/fonts in ordinary Git; put catalog media under `source/assets/lfs/` and use Git LFS for large binaries elsewhere. File, manifest, license and secret checks still apply before merging. Contributors do not need R2 credentials or a manual Actions step.

Every push to `main` starts `publish-template-catalog.yml`, now named **Publish and clean repository assets**. It replaces the separate game publication and manual PR preparation workflows:

1. Check out current merged `main` and fetch the required LFS sources. Serialized runs reconcile the latest tree, including assets left by a failed earlier run.
2. Upload eligible media and playable game bundles using the existing immutable SHA-256 namespaces. Verify public bytes before deleting any source. Publish the source catalog so consumers do not wait for cleanup CI.
3. Replace media links, source hashes and download records together. Games retain their card, cover, Markdown documentation and licenses; Tidebreaker remains a local offline starter. Other games use `templates/game-downloads.json` to download their verified bundle when played or remixed.
4. Validate the cleaned tree, push an automation branch and open a cleanup PR. The existing maintainer token allows its CI to run. Automatically Squash merge only after CI, required review and unresolved-thread rules permit it; no branch protection is bypassed.
5. Publish the resulting main catalog. The next main run finds no remaining cleanup and creates no extra PR.

A failed upload or public readback leaves source on main. A changed main head stops a stale cleanup before it is proposed or when it is checked for merging. Failed CI, conflicts, review requests or a timeout leave the cleanup PR open and preserve main's source. Retry the failed run after resolving its cause, or let the next main push reconcile outstanding source. Existing cleanup branches are reused only when their exact tree and parent match; closed PRs are not recreated. Files excluded from game bundles, including hidden files and local publication records, are also excluded from cleanup.

### Repository configuration

Use the existing `OPENGAME_MEDIA_MAINTAINER_TOKEN` with repository contents, PR and check-read access. It pushes the cleanup branch and opens/merges its PR; a default Actions token would not trigger that PR's CI. The original contributor PR and fork do not need maintainer edits.

The workflow reuses `OPENGAME_R2_ACCESS_KEY_ID`, `OPENGAME_R2_SECRET_ACCESS_KEY`, `OPENGAME_R2_BUCKET` and `OPENGAME_R2_ENDPOINT`. The public origin is `https://releases.open-design.ai`; new objects stay in the OpenGame namespaces. Existing hash-verified OpenMotion URLs remain readable. The workflow does not deploy the application or publish npm packages.

### Read and package transferred media

Catalog search and MCP detail read local source and return the public preview/poster URL. They do not download media in the background. HTML and Markdown use public asset URLs. Reading the logical source asset through the local API downloads and verifies its bounded body.

For legacy Skill cards without a versioned Studio preview source, the registered URL in `repository-media.json` takes precedence for both animations and WebP posters. Existing covers without a registry entry use their [pinned public source snapshots](../studio/skill-cover-attribution.md). New animations and posters use Git LFS in their PR and receive registered URLs during automatic publication after merging. If the preview host is unreachable, Studio falls back to the Skill card's built-in motif illustration.

Skill cards and curated Model Hub showcases stream previews from immutable public URLs. To add or replace a Studio preview, commit its source with Git LFS under `studio/preview-media/` using its logical filename (for example `bubble-field.mp4` or `hub-sd-1.mp4`). A new filename also needs a Studio consumer. Both the image build and the release job derive the same content hash from the LFS pointer or hydrated bytes. Older previews retain their entries in `repository-media.json`; a versioned source takes precedence for the same filename. The [cover attribution](../studio/skill-cover-attribution.md) records the historical source snapshots.

Before promoting images to cloud test, the release workflow verifies every referenced Studio preview on the public CDN and hydrates only missing Git LFS sources on demand before conditionally creating missing objects. Already-published previews remain unhydrated pointers during routine deployments so GitHub LFS bandwidth is not spent re-downloading existing media. A hash, size, upload or public readback failure blocks promotion. Only the current release's filename-to-hash map is included in the client. Each environment activates its map by deploying its image digest, so an updated test image and a previous production image can use different versions concurrently. Both use the shared public, immutable media store. Unpublished or confidential assets do not belong there. This workflow does not promote production or publish the Prism template catalog.

Other optional media retains its local logical path in `repository-media.json`. Fetch one scope or the complete legacy set:

```sh
npm run media:pull -- library/skills/openmotion-design-remix

# Recover original README artwork at its recorded local paths.
npm run media:pull -- docs/readme

# Fetch a prepared Skill preview for local editing.
npm run media:pull -- studio/src/motion/skill-covers/example.mp4

# Restore registered media used by full bundles and resource verification.
npm run media:pull
```

Only those registered files are downloaded, with size/hash verification and atomic replacement. Skill card animations and WebP posters are excluded from an unscoped pull because Studio loads them on demand. These commands do not fetch all catalog media. Legacy files still in LFS need the scoped pulls above. Full bundles and resource verification explicitly fetch both stores; npm application packages exclude showcase and optional Library payloads.

### Checks and history

Stage changes, then run `npm run templates:check` and `npm run storage:check` to validate the final tree. Ordinary Git checkout contents above 128 MiB produce an advisory warning, including the measured size, rather than a validation failure. This applies to PR CI, local checks and media preparation, including new growth. The catalog has no separate aggregate hard cap. The publication job validates its cleaned index before opening the automatic cleanup PR. Newly staged ordinary files above 1 MiB still fail. Catalog small assets are limited to 100 KB, media files to 50 MiB and total assets per template to 150 MiB. Metadata, source manifests, canonical URLs, identities and duplicate local/remote storage are checked without downloading media.

PR CI validates source, manifests and canonical LFS pointers without R2 credentials. An explicit base SHA can additionally audit new history. Post-merge cleanup removes files from the current tree; it does not rewrite Git history or delete historical LFS objects. Old commits remain reproducible, and normal clones still exclude optional LFS downloads by default.
