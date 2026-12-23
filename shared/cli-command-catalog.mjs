// Public command names and compatibility routes; never put secrets here.
export const CLI_COMMAND_CATALOG = [
  {
    "command": "web search",
    "legacy_path": "/web-search",
    "parameters": [
      "query",
      "search_query",
      "searchQuery",
      "max_results",
      "maxResults"
    ]
  },
  {
    "command": "github summary",
    "legacy_path": "/github-summary",
    "parameters": [
      "item_type",
      "itemType",
      "type",
      "kind",
      "scope",
      "max_results",
      "maxResults",
      "repo",
      "repository",
      "owner",
      "organization",
      "org",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "github ls",
    "legacy_path": "/github-cli/ls",
    "parameters": [
      "repo",
      "repository",
      "path",
      "ref",
      "branch",
      "sha",
      "recursive",
      "max_entries",
      "maxEntries",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "github cat",
    "legacy_path": "/github-cli/cat",
    "parameters": [
      "repo",
      "repository",
      "path",
      "ref",
      "branch",
      "sha",
      "max_bytes",
      "maxBytes",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "github issue-create",
    "legacy_path": "/github-issues/create",
    "parameters": [
      "repo",
      "repository",
      "title",
      "body",
      "labels",
      "assignees",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "github issue-update",
    "legacy_path": "/github-issues/update",
    "parameters": [
      "repo",
      "repository",
      "number",
      "issue_number",
      "issueNumber",
      "title",
      "body",
      "comment",
      "state",
      "state_reason",
      "stateReason",
      "labels",
      "assignees",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "himalaya accounts",
    "legacy_path": "/cli/himalaya/accounts",
    "parameters": []
  },
  {
    "command": "himalaya email-list",
    "legacy_path": "/cli/himalaya/email-list",
    "parameters": [
      "unread",
      "from",
      "since",
      "limit",
      "query",
      "search_query",
      "searchQuery",
      "folder",
      "account",
      "page",
      "page_size",
      "pageSize",
      "max_results",
      "maxResults",
      "all_pages",
      "allPages",
      "max_pages",
      "maxPages",
      "max_items",
      "maxItems",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "himalaya email-read",
    "legacy_path": "/cli/himalaya/email-read",
    "parameters": [
      "id",
      "envelope_id",
      "envelopeId",
      "folder",
      "account",
      "include_headers",
      "includeHeaders",
      "mark_seen",
      "markSeen",
      "include_raw",
      "includeRaw",
      "max_body_chars",
      "maxBodyChars",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "image inspect",
    "legacy_path": "/cli/image/inspect",
    "parameters": [
      "id",
      "envelope_id",
      "envelopeId",
      "url",
      "href",
      "folder",
      "account",
      "image_index",
      "imageIndex",
      "image_id",
      "imageId",
      "cid",
      "content_id",
      "contentId",
      "prompt",
      "max_images",
      "maxImages",
      "max_image_bytes",
      "maxImageBytes",
      "max_original_bytes",
      "maxOriginalBytes",
      "max_raw_bytes",
      "maxRawBytes",
      "timeout_ms",
      "timeoutMs"
    ]
  },
  {
    "command": "himalaya email-image-inspect",
    "legacy_path": "/cli/himalaya/email-image-inspect",
    "parameters": [
      "id",
      "envelope_id",
      "envelopeId",
      "folder",
      "account",
      "image_index",
      "imageIndex",
      "image_id",
      "imageId",
      "cid",
      "content_id",
      "contentId",
      "prompt",
      "max_images",
      "maxImages",
      "max_image_bytes",
      "maxImageBytes",
      "max_original_bytes",
      "maxOriginalBytes",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "himalaya email-images",
    "legacy_path": "/cli/himalaya/email-images",
    "parameters": [
      "id",
      "envelope_id",
      "envelopeId",
      "folder",
      "account",
      "include_embedded",
      "includeEmbedded",
      "include_attachments",
      "includeAttachments",
      "include_data",
      "includeData",
      "max_images",
      "maxImages",
      "max_results",
      "maxResults",
      "max_image_bytes",
      "maxImageBytes",
      "max_original_bytes",
      "maxOriginalBytes",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "himalaya email-archive",
    "legacy_path": "/cli/himalaya/email-archive",
    "parameters": [
      "id",
      "envelope_id",
      "envelopeId",
      "ids",
      "envelope_ids",
      "envelopeIds",
      "folder",
      "archive_folder",
      "archiveFolder",
      "account",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "himalaya draft-create",
    "legacy_path": "/cli/himalaya/draft-create",
    "parameters": [
      "to",
      "cc",
      "bcc",
      "subject",
      "body",
      "message",
      "draft_folder",
      "draftFolder",
      "account",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "himalaya draft-reply",
    "legacy_path": "/cli/himalaya/draft-reply",
    "parameters": [
      "id",
      "envelope_id",
      "envelopeId",
      "folder",
      "body",
      "message",
      "reply_all",
      "replyAll",
      "draft_folder",
      "draftFolder",
      "account",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "himalaya email-forward",
    "legacy_path": "/cli/himalaya/email-forward",
    "parameters": [
      "id",
      "envelope_id",
      "envelopeId",
      "folder",
      "to",
      "cc",
      "bcc",
      "subject",
      "body",
      "message",
      "draft_folder",
      "draftFolder",
      "account",
      "max_original_bytes",
      "maxOriginalBytes",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "himalaya reply-all-draft",
    "legacy_path": "/cli/himalaya/create-reply-all-draft",
    "parameters": [
      "id",
      "envelope_id",
      "envelopeId",
      "folder",
      "body",
      "message",
      "draft_folder",
      "draftFolder",
      "account",
      "max_original_bytes",
      "maxOriginalBytes",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "himalaya forward-draft",
    "legacy_path": "/cli/himalaya/create-forward-draft",
    "parameters": [
      "id",
      "envelope_id",
      "envelopeId",
      "folder",
      "to",
      "cc",
      "bcc",
      "subject",
      "body",
      "message",
      "draft_folder",
      "draftFolder",
      "account",
      "max_original_bytes",
      "maxOriginalBytes",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "himalaya email-send",
    "legacy_path": "/cli/himalaya/email-send",
    "parameters": [
      "to",
      "cc",
      "bcc",
      "subject",
      "body",
      "message",
      "account",
      "emergency",
      "previewed",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "photos email",
    "legacy_path": "/cli/photos/email",
    "parameters": [
      "id",
      "photo_id",
      "photoId"
    ]
  },
  {
    "command": "photos faces",
    "legacy_path": "/cli/photos/faces",
    "parameters": [
      "id"
    ]
  },
  {
    "command": "photos analyze",
    "legacy_path": "/cli/photos/analyze",
    "parameters": [
      "id",
      "question"
    ]
  },
  {
    "command": "photos edit",
    "legacy_path": "/cli/photos/edit",
    "parameters": [
      "id",
      "title",
      "description",
      "caption",
      "previewed"
    ]
  },
  {
    "command": "contacts search",
    "legacy_path": "/cli/contacts/search",
    "parameters": [
      "query",
      "name",
      "limit"
    ]
  },
  {
    "command": "whatsapp chats",
    "legacy_path": "/cli/whatsapp/chats",
    "parameters": [
      "query",
      "limit",
      "unread"
    ]
  },
  {
    "command": "whatsapp messages",
    "legacy_path": "/cli/whatsapp/messages",
    "parameters": [
      "chat",
      "limit",
      "after",
      "before"
    ]
  },
  {
    "command": "whatsapp search",
    "legacy_path": "/cli/whatsapp/search",
    "parameters": [
      "query",
      "chat",
      "limit",
      "after",
      "before"
    ]
  },
  {
    "command": "whatsapp send",
    "legacy_path": "/cli/whatsapp/send",
    "parameters": [
      "to",
      "text",
      "message",
      "previewed"
    ]
  },
  {
    "command": "notes edit",
    "legacy_path": "/cli/notes/edit",
    "parameters": [
      "op",
      "id",
      "line",
      "lines",
      "with",
      "title",
      "folder",
      "expected_modified_at",
      "previewed"
    ]
  },
  {
    "command": "imessage send",
    "legacy_path": "/cli/imessage/send",
    "parameters": [
      "to",
      "text",
      "message",
      "service",
      "previewed"
    ]
  },
  {
    "command": "imessage send-photo",
    "legacy_path": "/cli/imessage/send-photo",
    "parameters": [
      "to",
      "id",
      "text",
      "previewed"
    ]
  },
  {
    "command": "sendgrid email-send",
    "legacy_path": "/cli/sendgrid/email-send",
    "parameters": [
      "from",
      "to",
      "cc",
      "bcc",
      "subject",
      "body",
      "message",
      "text",
      "html",
      "previewed",
      "timeout_ms",
      "timeoutMs"
    ]
  },
  {
    "command": "otter speeches-list",
    "legacy_path": "/cli/otter/speeches-list",
    "parameters": [
      "source",
      "days",
      "page_size",
      "pageSize",
      "max_results",
      "maxResults",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "otter speech-get",
    "legacy_path": "/cli/otter/speech-get",
    "parameters": [
      "speech_id",
      "speechId",
      "otid",
      "id",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "otter speech-search",
    "legacy_path": "/cli/otter/speech-search",
    "parameters": [
      "speech_id",
      "speechId",
      "otid",
      "id",
      "query",
      "search_query",
      "searchQuery",
      "speaker",
      "speaker_name",
      "speakerName",
      "size",
      "max_results",
      "maxResults",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "github common",
    "legacy_path": "/cli/github/common",
    "parameters": [
      "action",
      "repo",
      "repository",
      "owner",
      "organization",
      "number",
      "issue_number",
      "issueNumber",
      "pr_number",
      "prNumber",
      "state",
      "query",
      "search_query",
      "searchQuery",
      "limit",
      "max_results",
      "maxResults",
      "visibility",
      "include_archived",
      "includeArchived",
      "include_forks",
      "includeForks",
      "sort",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "rss feeds",
    "legacy_path": "/cli/rss/feeds",
    "parameters": []
  },
  {
    "command": "rss recent",
    "legacy_path": "/cli/rss/recent",
    "parameters": [
      "feed_id",
      "feedId",
      "limit",
      "max_results",
      "maxResults",
      "max_excerpt_chars",
      "maxExcerptChars",
      "refresh"
    ]
  },
  {
    "command": "rss search",
    "legacy_path": "/cli/rss/search",
    "parameters": [
      "feed_id",
      "feedId",
      "query",
      "search_query",
      "searchQuery",
      "start_date",
      "startDate",
      "end_date",
      "endDate",
      "limit",
      "max_results",
      "maxResults",
      "max_excerpt_chars",
      "maxExcerptChars",
      "refresh"
    ]
  },
  {
    "command": "rss article-text",
    "legacy_path": "/cli/rss/article-text",
    "parameters": [
      "entry_id",
      "entryId",
      "id",
      "article_url",
      "articleUrl",
      "url",
      "feed_id",
      "feedId",
      "max_text_chars",
      "maxTextChars",
      "refresh"
    ]
  },
  {
    "command": "rss refresh",
    "legacy_path": "/cli/rss/refresh",
    "parameters": [
      "feed_id",
      "feedId"
    ]
  },
  {
    "command": "web fetch",
    "legacy_path": "/cli/url-fetch",
    "parameters": [
      "url",
      "href",
      "method",
      "purpose",
      "follow_redirects",
      "followRedirects",
      "include_html",
      "includeHtml",
      "max_body_chars",
      "maxBodyChars",
      "max_response_bytes",
      "maxResponseBytes",
      "max_raw_bytes",
      "maxRawBytes",
      "timeout_ms",
      "timeoutMs",
      "form",
      "form_data",
      "formData",
      "body",
      "payload",
      "data",
      "content_type",
      "contentType",
      "headers",
      "cookies",
      "cookie",
      "csrf_token",
      "csrfToken",
      "csrf_field",
      "csrfField",
      "extract_csrf",
      "extractCsrf"
    ]
  },
  {
    "command": "claude code",
    "legacy_path": "/cli/claude-code",
    "parameters": [
      "action",
      "task",
      "command",
      "prompt",
      "repo_path",
      "repoPath",
      "working_directory",
      "workingDirectory",
      "session_id",
      "sessionId",
      "job_id",
      "jobId",
      "mode",
      "instructions",
      "steering_instructions",
      "steeringInstructions",
      "message",
      "max_seconds",
      "maxSeconds"
    ]
  },
  {
    "command": "opencode session",
    "legacy_path": "/cli/opencode-session",
    "parameters": [
      "action",
      "task",
      "command",
      "prompt",
      "repo_path",
      "repoPath",
      "working_directory",
      "workingDirectory",
      "session_id",
      "sessionId",
      "job_id",
      "jobId",
      "mode",
      "instructions",
      "steering_instructions",
      "steeringInstructions",
      "message",
      "max_seconds",
      "maxSeconds"
    ]
  },
  {
    "command": "history search",
    "legacy_path": "/conversation-history/search",
    "parameters": [
      "query",
      "search_query",
      "searchQuery",
      "start_date",
      "startDate",
      "end_date",
      "endDate",
      "limit",
      "max_results",
      "maxResults"
    ]
  },
  {
    "command": "history get",
    "legacy_path": "/conversation-history/get",
    "parameters": [
      "conversation_id",
      "conversationId",
      "id",
      "include_transcript",
      "includeTranscript",
      "include_tool_details",
      "includeToolDetails",
      "max_transcript_turns",
      "maxTranscriptTurns",
      "max_tool_items",
      "maxToolItems"
    ]
  },
  {
    "command": "slack auth",
    "legacy_path": "/cli/slack/auth",
    "parameters": [
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "slack conversations",
    "legacy_path": "/cli/slack/conversations",
    "parameters": [
      "types",
      "limit",
      "max_results",
      "maxResults",
      "exclude_archived",
      "excludeArchived",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "slack read",
    "legacy_path": "/cli/slack/read",
    "parameters": [
      "channel",
      "conversation",
      "permalink",
      "thread_ts",
      "limit",
      "max_results",
      "maxResults",
      "exclude_replies",
      "exclude_self",
      "oldest",
      "latest",
      "fields",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "slack thread",
    "legacy_path": "/cli/slack/thread",
    "parameters": [
      "channel",
      "conversation",
      "permalink",
      "thread_ts",
      "limit",
      "max_results",
      "maxResults",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "slack search",
    "legacy_path": "/cli/slack/search",
    "parameters": [
      "query",
      "search_query",
      "searchQuery",
      "in",
      "in_channel",
      "from",
      "limit",
      "max_results",
      "maxResults",
      "sort",
      "sort_dir",
      "sortDir",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "slack unread",
    "legacy_path": "/cli/slack/unread",
    "parameters": [
      "types",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "slack user-info",
    "legacy_path": "/cli/slack/user-info",
    "parameters": [
      "user",
      "id",
      "handle",
      "email",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "slack inspect-image",
    "legacy_path": "/cli/slack/inspect-image",
    "parameters": [
      "file_id",
      "fileId",
      "id",
      "file",
      "url",
      "channel",
      "conversation",
      "permalink",
      "thread_ts",
      "threadTs",
      "ts",
      "message_ts",
      "messageTs",
      "index",
      "limit",
      "prompt",
      "question",
      "workspace",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "slack send",
    "legacy_path": "/cli/slack/send",
    "parameters": [
      "to",
      "recipient",
      "channel",
      "user",
      "text",
      "message",
      "body",
      "thread_ts",
      "permalink",
      "emoji",
      "previewed",
      "confirmation_id",
      "confirm_id",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "slack reply",
    "legacy_path": "/cli/slack/reply",
    "parameters": [
      "to",
      "recipient",
      "channel",
      "text",
      "message",
      "body",
      "thread_ts",
      "permalink",
      "emoji",
      "previewed",
      "confirmation_id",
      "confirm_id",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "slack react",
    "legacy_path": "/cli/slack/react",
    "parameters": [
      "emoji",
      "channel_id",
      "channel",
      "timestamp",
      "ts",
      "message_ts",
      "permalink",
      "previewed",
      "confirmation_id",
      "confirm_id",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "outlook status",
    "legacy_path": "/cli/outlook/status",
    "parameters": [
      "account"
    ]
  },
  {
    "command": "outlook session",
    "legacy_path": "/cli/outlook/session",
    "parameters": [
      "refresh",
      "rotate"
    ]
  },
  {
    "command": "outlook messages",
    "legacy_path": "/cli/outlook/messages",
    "parameters": [
      "account",
      "limit",
      "max_results",
      "maxResults",
      "unread",
      "from",
      "sender",
      "from_email",
      "fromEmail",
      "since",
      "start_date",
      "startDate",
      "search",
      "query",
      "search_query",
      "searchQuery",
      "folder",
      "max_raw_bytes",
      "maxRawBytes"
    ]
  },
  {
    "command": "outlook read",
    "legacy_path": "/cli/outlook/read",
    "parameters": [
      "account",
      "id",
      "message_id",
      "messageId",
      "max_body_chars",
      "maxBodyChars"
    ]
  },
  {
    "command": "outlook attachments",
    "legacy_path": "/cli/outlook/attachments",
    "parameters": [
      "account",
      "id",
      "message_id",
      "messageId",
      "include_data",
      "includeData",
      "max_data_bytes",
      "maxDataBytes",
      "images_only",
      "imagesOnly",
      "index",
      "attachment_index",
      "attachmentIndex",
      "content_id",
      "contentId",
      "cid",
      "attachment_id",
      "attachmentId",
      "offset",
      "length"
    ]
  },
  {
    "command": "outlook attachment-inspect",
    "legacy_path": "/cli/outlook/attachment-inspect",
    "parameters": [
      "account",
      "id",
      "message_id",
      "messageId",
      "index",
      "attachment_index",
      "attachmentIndex",
      "content_id",
      "contentId",
      "cid",
      "prompt"
    ]
  },
  {
    "command": "outlook search",
    "legacy_path": "/cli/outlook/search",
    "parameters": [
      "account",
      "query",
      "search",
      "search_query",
      "searchQuery",
      "limit",
      "max_results",
      "maxResults"
    ]
  },
  {
    "command": "outlook draft-reply",
    "legacy_path": "/cli/outlook/draft-reply",
    "parameters": [
      "account",
      "id",
      "message_id",
      "messageId",
      "body",
      "message",
      "text",
      "body_html",
      "bodyHtml",
      "html",
      "reply_all",
      "replyAll",
      "add_to",
      "addTo",
      "add_cc",
      "addCc",
      "inline_images",
      "inlineImages"
    ]
  },
  {
    "command": "outlook draft-new",
    "legacy_path": "/cli/outlook/draft-new",
    "parameters": [
      "account",
      "to",
      "cc",
      "subject",
      "body",
      "message",
      "text",
      "body_html",
      "bodyHtml",
      "html",
      "inline_images",
      "inlineImages"
    ]
  },
  {
    "command": "outlook draft-delete",
    "legacy_path": "/cli/outlook/draft-delete",
    "parameters": [
      "account",
      "id",
      "message_id",
      "messageId"
    ]
  },
  {
    "command": "outlook agenda",
    "legacy_path": "/cli/outlook/agenda",
    "parameters": [
      "account",
      "today",
      "tomorrow",
      "start_date",
      "startDate",
      "end_date",
      "endDate",
      "limit",
      "max_results",
      "maxResults"
    ]
  },
  {
    "command": "outlook freebusy",
    "legacy_path": "/cli/outlook/freebusy",
    "parameters": [
      "account",
      "emails",
      "email",
      "people",
      "attendees",
      "today",
      "tomorrow",
      "start_date",
      "startDate",
      "end_date",
      "endDate",
      "day_start",
      "dayStart",
      "day_end",
      "dayEnd",
      "min_minutes",
      "minMinutes",
      "weekends"
    ]
  },
  {
    "command": "keystats get",
    "legacy_path": "/cli/keystats/get",
    "parameters": [
      "only",
      "sections",
      "top",
      "fresh",
      "timeout_ms",
      "timeoutMs"
    ]
  },
  {
    "command": "context latest",
    "legacy_path": "/cli/context/latest",
    "parameters": [
      "scope",
      "fresh",
      "max_age",
      "maxAge",
      "max_words",
      "maxWords",
      "caller",
      "trigger",
      "only",
      "timeout_ms",
      "timeoutMs"
    ]
  },
  {
    "command": "gcal agenda",
    "legacy_path": "/cli/gcal/agenda",
    "parameters": [
      "today",
      "tomorrow",
      "week",
      "days",
      "timezone",
      "time_zone",
      "timeZone",
      "calendar_id",
      "calendarId"
    ]
  },
  {
    "command": "gcal events",
    "legacy_path": "/cli/gcal/events",
    "parameters": [
      "calendar_id",
      "calendarId",
      "time_min",
      "timeMin",
      "time_max",
      "timeMax",
      "query",
      "q",
      "max_results",
      "maxResults",
      "limit",
      "single_events",
      "singleEvents"
    ]
  },
  {
    "command": "gcal get",
    "legacy_path": "/cli/gcal/get",
    "parameters": [
      "event_id",
      "eventId",
      "id",
      "calendar_id",
      "calendarId"
    ]
  },
  {
    "command": "gcal create",
    "legacy_path": "/cli/gcal/create",
    "parameters": [
      "calendar_id",
      "calendarId",
      "summary",
      "title",
      "start",
      "end",
      "location",
      "description",
      "attendees",
      "recurrence",
      "timezone",
      "time_zone",
      "timeZone",
      "send_updates",
      "sendUpdates",
      "confirmation_id",
      "confirmationId"
    ]
  },
  {
    "command": "gcal respond",
    "legacy_path": "/cli/gcal/respond",
    "parameters": [
      "event_id",
      "eventId",
      "id",
      "calendar_id",
      "calendarId",
      "response",
      "status",
      "response_status",
      "responseStatus",
      "attendee_email",
      "attendeeEmail",
      "email",
      "comment",
      "send_updates",
      "sendUpdates",
      "confirmation_id",
      "confirmationId"
    ]
  },
  {
    "command": "gcal update",
    "legacy_path": "/cli/gcal/update",
    "parameters": [
      "event_id",
      "eventId",
      "id",
      "calendar_id",
      "calendarId",
      "summary",
      "title",
      "start",
      "end",
      "location",
      "description",
      "attendees",
      "add_attendees",
      "addAttendees",
      "timezone",
      "time_zone",
      "timeZone",
      "send_updates",
      "sendUpdates",
      "confirmation_id",
      "confirmationId"
    ]
  },
  {
    "command": "t3 environments",
    "legacy_path": "/cli/t3/environments",
    "parameters": [
      "base_dir",
      "baseDir"
    ]
  },
  {
    "command": "t3 list",
    "legacy_path": "/cli/t3/list",
    "parameters": [
      "project",
      "project_id",
      "projectId",
      "status",
      "limit",
      "max_results",
      "maxResults",
      "base_dir",
      "baseDir"
    ]
  },
  {
    "command": "t3 status",
    "legacy_path": "/cli/t3/status",
    "parameters": [
      "thread_id",
      "threadId",
      "id",
      "session_id",
      "sessionId",
      "messages",
      "limit",
      "base_dir",
      "baseDir"
    ]
  },
  {
    "command": "t3 start",
    "legacy_path": "/cli/t3/start",
    "parameters": [
      "project",
      "project_id",
      "projectId",
      "message",
      "prompt",
      "task",
      "title",
      "environment",
      "env",
      "provider",
      "provider_instance_id",
      "providerInstanceId",
      "model",
      "effort",
      "reasoning_effort",
      "reasoningEffort",
      "options",
      "worktree",
      "branch",
      "base_dir",
      "baseDir",
      "confirmation_id",
      "confirmationId"
    ]
  }
];
export const LEGACY_TOOL_PATHS = CLI_COMMAND_CATALOG.map(item => item.legacy_path);
