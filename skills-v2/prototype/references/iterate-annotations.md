# Iterating from Design Studio Annotations

Users annotate rendered HTML elements and regions in Design Studio (Comment pin, Region box, Pen markup) and click **Copy to Agent** to send an `<attached-preview-comments>` brief.

## Scoped revision loop

1. **Read current comments and revision:** call preview annotation management (`action="list"`, `projectId`) and design project management (`action="get"`, `projectId`).
2. **Read affected files:** call design file editing (`action="read_file"`, `projectId`, `path`).
3. **Edit only the marked scope:** modify only the elements, styles, regions or slides identified in the open comments unless the user explicitly requested broader changes. Preserve unrelated sections, tokens and interactions.
4. **Save as a new version:** call design file editing (`action="write"`, `projectId`, `expectedRevision`, `requestId`, `files`, `summary` citing the addressed comment IDs). On `VERSION_CONFLICT`, re-read the project and re-apply against the latest revision.
5. **Resolve addressed comments:** for each addressed comment, call preview annotation management (`action="update"`, `projectId`, `commentId`, `status="resolved"`, `expectedCommentRevision`).
6. **Open the updated preview:** call design project management (`action="open"`, `projectId`). The Design Studio editor polls project state and automatically refreshes the preview.

## Version history and rollback

- List snapshots with design file editing (`action="list_versions"`, `projectId`).
- Switch to a saved version with design file editing (`action="restore_version"`, `projectId`, `versionId`, `expectedRevision`, `requestId`). Selecting `v3` while on `v5` makes `v3` current and keeps `v4` and `v5` available. The next edit creates `v6`. If `v3` is already current and its files and entry point match, the tool returns `changed: false`.
