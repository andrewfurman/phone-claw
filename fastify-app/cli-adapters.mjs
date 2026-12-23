import { claudeCodeTool } from "./claude-code-tools.mjs";
import { conversationHistoryGet, conversationHistorySearch } from "./conversation-history.mjs";
import { githubCliCommon, himalayaCreateForwardDraft, himalayaCreateReplyAllDraft, himalayaDraftCreate, himalayaDraftReply, himalayaEmailArchive, himalayaEmailImageInspect, himalayaEmailImages, phoneclawImageInspect, himalayaEmailForward, himalayaEmailList, himalayaEmailRead, himalayaEmailSend, otterSpeechGet, otterSpeechSearch, otterSpeechesList, urlFetch } from "./cli-tools.mjs";
import { sendgridEmailSend } from "./sendgrid-tools.mjs";
import { photosEmail, photosFaces, photosAnalyze, photosEdit, imessageSendPhoto } from "./photos-tools.mjs";
import { contactsSearch } from "./contacts-tools.mjs";
import { imessageSend } from "./imessage-tools.mjs";
import { notesEdit } from "./notes-tools.mjs";
import { whatsappChats, whatsappMessages, whatsappSearch, whatsappSend } from "./whatsapp-tools.mjs";
import { rssConfiguredEntryFullText, rssConfiguredRecentEntries, rssConfiguredSearchEntries, rssListConfiguredFeeds, rssRefreshConfiguredFeeds } from "./rss-feed-tools.mjs";
import { githubCliCatGh, githubCliLsGh, githubIssueCreateGh, githubIssueUpdateGh, githubSummaryGh } from "./github-gh-tools.mjs";
import { basicWebSearch } from "../shared/basic-web-search.mjs";
import { slackAuthStatus, slackConversationsList, slackInspectImage, slackRead, slackSearchMessages, slackUnreadSummary, slackUserInfo, slackMessageSend, slackReact } from "./slack-tools.mjs";
import { keyStats } from "./keystats-tools.mjs";
import { contextLatest } from "./context-tools.mjs";
import { gcalAgenda, gcalEventCreate, gcalEventGet, gcalEventRespond, gcalEventsList, gcalEventUpdate } from "./gcal-tools.mjs";
import { t3Environments, t3SessionsList, t3SessionStart, t3SessionStatus } from "./t3-tools.mjs";
import { listWorkAccounts, outlookAgenda, outlookAttachmentInspect, outlookAttachments, outlookDeleteDraft, outlookDraftNew, outlookDraftReply, outlookFreeBusy, outlookMessages, outlookRead, outlookSearch, outlookSession, outlookStatus, resolveWorkAccountAlias } from "./outlook-tools.mjs";

// Existing domain behavior behind the phoneclaw CLI, including caches and async jobs.
// Native CLIs do not need entries here: install/configure them and use run_cli args.
// Work accounts (CoverNode / AD-GA Outlook) are read-only and served by the Outlook
// browser-session backend. Himalaya write/media commands must never silently fall
// through to the default Gmail account when a work account is named.
const WORK_ACCOUNT_BLOCKED_STATUS = "work_account_read_only";
function workAccountBlocked(body) {
  const key = resolveWorkAccountAlias(body?.account);
  if (!key) return null;
  return {
    ok: false,
    status: WORK_ACCOUNT_BLOCKED_STATUS,
    account: key,
    answer_text: `For the ${key} work account I can list, search, read, view attachments and images (outlook attachments, outlook attachment-inspect) and save drafts, but not send, forward, archive or mark messages.`,
  };
}
function guardWorkAccount(adapter) {
  return (body, context) => workAccountBlocked(body) || adapter(body, context);
}

function workDraftReply(body, context, replyAll) {
  return outlookDraftReply({
    account: body.account,
    id: body.id || body.message_id || body.messageId || body.envelope_id || body.envelopeId,
    body: body.body || body.message || body.text,
    bodyHtml: body.body_html || body.bodyHtml || body.html,
    replyAll,
    addTo: body.add_to || body.addTo,
    addCc: body.add_cc || body.addCc,
    inlineImages: body.inline_images || body.inlineImages,
    confirmed: context.confirmed,
  });
}

function workDraftNew(body, context) {
  return outlookDraftNew({
    account: body.account,
    to: body.to,
    cc: body.cc,
    subject: body.subject,
    body: body.body || body.message || body.text,
    bodyHtml: body.body_html || body.bodyHtml || body.html,
    inlineImages: body.inline_images || body.inlineImages,
    confirmed: context.confirmed,
  });
}

export const commandAdapters = {
  "web search": (body, context) => basicWebSearch({ query: body.query || body.search_query || body.searchQuery, maxResults: body.max_results || body.maxResults || 5, provider: process.env.WEB_SEARCH_PROVIDER, tavilyApiKey: process.env.TAVILY_API_KEY, tavilySearchDepth: process.env.TAVILY_SEARCH_DEPTH }),
  "github summary": (body, context) => githubSummaryGh({
      username: process.env.GITHUB_USERNAME,
      itemType: body.item_type || body.itemType || body.type || body.kind,
      scope: body.scope,
      maxResults: body.max_results || body.maxResults || 5,
      repo: body.repo || body.repository,
      owner: body.owner,
      organization: body.organization || body.org,
      maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
    }),
  "github ls": (body, context) => githubCliLsGh({
      repo: body.repo || body.repository,
      path: body.path || "",
      ref: body.ref || body.branch || body.sha,
      recursive: body.recursive,
      maxEntries: body.max_entries || body.maxEntries,
      maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
    }),
  "github cat": (body, context) => githubCliCatGh({
      repo: body.repo || body.repository,
      path: body.path,
      ref: body.ref || body.branch || body.sha,
      maxBytes: body.max_bytes || body.maxBytes,
      maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
    }),
  "github issue-create": (body, context) => githubIssueCreateGh({
      repo: body.repo || body.repository,
      title: body.title,
      body: body.body,
      labels: body.labels,
      assignees: body.assignees,
      confirmed: context.confirmed,
      maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
    }),
  "github issue-update": (body, context) => githubIssueUpdateGh({
      repo: body.repo || body.repository,
      number: body.number,
      issueNumber: body.issue_number || body.issueNumber,
      title: body.title,
      body: body.body,
      comment: body.comment,
      state: body.state,
      stateReason: body.state_reason || body.stateReason,
      labels: body.labels,
      assignees: body.assignees,
      confirmed: context.confirmed,
      maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
    }),
  "himalaya accounts": () => ({
    ok: true,
    status: "ok",
    accounts: [
      { account: "default", provider: "gmail", access: "read/draft (Himalaya)", note: "Omit account for Andrew's personal Gmail." },
      ...listWorkAccounts(),
    ],
    answer_text: "Accounts: personal Gmail (default), covernode (read-only Outlook work email), adga (read-only Outlook work email). Pass account=covernode or account=adga to himalaya email-list / email-read.",
  }),
  "himalaya email-list": (body, context) => {
    const work = resolveWorkAccountAlias(body.account);
    if (work) {
      const query = body.query || body.search_query || body.searchQuery;
      const limit = body.page_size || body.pageSize || body.max_results || body.maxResults || body.limit;
      return query
        ? outlookSearch({ account: work, query, limit })
        : outlookMessages({ account: work, limit, unread: body.unread, from: body.from, since: body.since, folder: body.folder, maxRawBytes: body.max_raw_bytes || body.maxRawBytes });
    }
    return himalayaEmailList({
    query: body.query || body.search_query || body.searchQuery,
    folder: body.folder,
    account: body.account,
    page: body.page,
    pageSize: body.page_size || body.pageSize || body.max_results || body.maxResults,
    allPages: body.all_pages ?? body.allPages,
    maxPages: body.max_pages || body.maxPages,
    maxItems: body.max_items || body.maxItems,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
    });
  },
  "himalaya email-read": (body, context) => {
    const work = resolveWorkAccountAlias(body.account);
    if (work) {
      return outlookRead({ account: work, id: body.id || body.envelope_id || body.envelopeId, maxBodyChars: body.max_body_chars || body.maxBodyChars });
    }
    return himalayaEmailRead({
    id: body.id || body.envelope_id || body.envelopeId,
    folder: body.folder,
    account: body.account,
    includeHeaders: body.include_headers ?? body.includeHeaders,
    markSeen: body.mark_seen ?? body.markSeen,
    includeRaw: body.include_raw ?? body.includeRaw,
    maxBodyChars: body.max_body_chars || body.maxBodyChars,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
    });
  },
    "image inspect": (body, context) => phoneclawImageInspect({
    id: body.id || body.envelope_id || body.envelopeId,
    envelopeId: body.envelope_id || body.envelopeId,
    url: body.url || body.href,
    href: body.href,
    folder: body.folder,
    account: body.account,
    imageIndex: body.image_index ?? body.imageIndex,
    imageId: body.image_id || body.imageId || body.content_id || body.contentId || body.cid,
    cid: body.cid || body.content_id || body.contentId,
    prompt: body.prompt,
    maxImages: body.max_images || body.maxImages,
    maxImageBytes: body.max_image_bytes || body.maxImageBytes,
    maxOriginalBytes:
      body.max_original_bytes || body.maxOriginalBytes || body.max_raw_bytes || body.maxRawBytes,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
    timeoutMs: body.timeout_ms || body.timeoutMs,
  }),
  "himalaya email-image-inspect": (body, context) => himalayaEmailImageInspect({
    id: body.id || body.envelope_id || body.envelopeId,
    folder: body.folder,
    account: body.account,
    imageIndex: body.image_index ?? body.imageIndex,
    imageId: body.image_id || body.imageId || body.content_id || body.contentId || body.cid,
    cid: body.cid || body.content_id || body.contentId,
    prompt: body.prompt,
    maxImages: body.max_images || body.maxImages,
    maxImageBytes: body.max_image_bytes || body.maxImageBytes,
    maxOriginalBytes:
      body.max_original_bytes || body.maxOriginalBytes || body.max_raw_bytes || body.maxRawBytes,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "himalaya email-images": (body, context) => himalayaEmailImages({
    id: body.id || body.envelope_id || body.envelopeId,
    folder: body.folder,
    account: body.account,
    includeEmbedded: body.include_embedded ?? body.includeEmbedded,
    includeAttachments: body.include_attachments ?? body.includeAttachments,
    includeData: body.include_data ?? body.includeData,
    maxImages: body.max_images || body.maxImages || body.max_results || body.maxResults,
    maxImageBytes: body.max_image_bytes || body.maxImageBytes,
    maxOriginalBytes:
      body.max_original_bytes || body.maxOriginalBytes || body.max_raw_bytes || body.maxRawBytes,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "himalaya email-archive": (body, context) => himalayaEmailArchive({
    id: body.id || body.envelope_id || body.envelopeId,
    ids: body.ids || body.envelope_ids || body.envelopeIds,
    folder: body.folder,
    archiveFolder: body.archive_folder || body.archiveFolder,
    account: body.account,
    confirmed: context.confirmed,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "himalaya draft-create": (body, context) => resolveWorkAccountAlias(body.account) ? workDraftNew(body, context) : himalayaDraftCreate({
    to: body.to,
    cc: body.cc,
    bcc: body.bcc,
    subject: body.subject,
    body: body.body || body.message,
    draftFolder: body.draft_folder || body.draftFolder,
    account: body.account,
    confirmed: context.confirmed,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "himalaya draft-reply": (body, context) => resolveWorkAccountAlias(body.account) ? workDraftReply(body, context, body.reply_all ?? body.replyAll) : himalayaDraftReply({
    id: body.id || body.envelope_id || body.envelopeId,
    folder: body.folder,
    body: body.body || body.message,
    replyAll: body.reply_all ?? body.replyAll,
    draftFolder: body.draft_folder || body.draftFolder,
    account: body.account,
    confirmed: context.confirmed,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "himalaya email-forward": (body, context) => himalayaEmailForward({
    id: body.id || body.envelope_id || body.envelopeId,
    folder: body.folder,
    to: body.to,
    cc: body.cc,
    bcc: body.bcc,
    subject: body.subject,
    body: body.body || body.message,
    draftFolder: body.draft_folder || body.draftFolder,
    account: body.account,
    confirmed: context.confirmed,
    maxOriginalBytes:
      body.max_original_bytes || body.maxOriginalBytes || body.max_raw_bytes || body.maxRawBytes,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "himalaya reply-all-draft": (body, context) => resolveWorkAccountAlias(body.account) ? workDraftReply(body, context, true) : himalayaCreateReplyAllDraft({
    id: body.id || body.envelope_id || body.envelopeId,
    folder: body.folder,
    body: body.body || body.message,
    draftFolder: body.draft_folder || body.draftFolder,
    account: body.account,
    confirmed: context.confirmed,
    maxOriginalBytes:
      body.max_original_bytes || body.maxOriginalBytes || body.max_raw_bytes || body.maxRawBytes,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "himalaya forward-draft": (body, context) => himalayaCreateForwardDraft({
    id: body.id || body.envelope_id || body.envelopeId,
    folder: body.folder,
    to: body.to,
    cc: body.cc,
    bcc: body.bcc,
    subject: body.subject,
    body: body.body || body.message,
    draftFolder: body.draft_folder || body.draftFolder,
    account: body.account,
    confirmed: context.confirmed,
    maxOriginalBytes:
      body.max_original_bytes || body.maxOriginalBytes || body.max_raw_bytes || body.maxRawBytes,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "himalaya email-send": (body, context) => himalayaEmailSend({
    to: body.to,
    cc: body.cc,
    bcc: body.bcc,
    subject: body.subject,
    body: body.body || body.message,
    account: body.account,
    emergency: body.emergency,
    previewed: body.previewed,
    confirmed: context.confirmed,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "photos email": (body, context) => photosEmail({
    id: body.id || body.photo_id || body.photoId,
    confirmed: context.confirmed,
  }),
  "photos faces": body => photosFaces({ id: body.id || body.photo_id || body.photoId }),
  "photos analyze": body => photosAnalyze({ id: body.id || body.photo_id || body.photoId, question: body.question || body.prompt }),
  "photos edit": (body, context) => photosEdit({
    id: body.id || body.photo_id || body.photoId,
    title: body.title,
    description: body.description ?? body.caption,
    previewed: body.previewed,
    confirmed: context.confirmed,
  }),
  "contacts search": body => contactsSearch({ query: body.query || body.name, limit: body.limit }),
  "whatsapp chats": body => whatsappChats({
    query: body.query || body.name,
    limit: body.limit || body.max_results,
    unread: body.unread,
  }),
  "whatsapp messages": body => whatsappMessages({
    chat: body.chat || body.chat_jid || body.jid,
    limit: body.limit || body.max_results,
    after: body.after,
    before: body.before,
  }),
  "whatsapp search": body => whatsappSearch({
    query: body.query || body.search_query,
    chat: body.chat || body.chat_jid || body.jid,
    limit: body.limit || body.max_results,
    after: body.after,
    before: body.before,
  }),
  "whatsapp send": (body, context) => whatsappSend({
    to: body.to || body.recipient || body.chat || body.jid,
    text: body.text || body.message || body.body,
    previewed: body.previewed,
    confirmed: context.confirmed,
  }),
  "notes edit": (body, context) => notesEdit({
    op: body.op || body.action,
    id: body.id || body.note_id,
    line: body.line || body.target,
    lines: body.lines,
    text: body.text,
    with: body.with || body.new_text || body.replacement,
    title: body.title,
    folder: body.folder,
    expected_modified_at: body.expected_modified_at,
    previewed: body.previewed,
    confirmed: context.confirmed,
  }),
  "imessage send": (body, context) => imessageSend({
    to: body.to || body.recipient || body.phone,
    text: body.text || body.message || body.body,
    service: body.service,
    previewed: body.previewed,
    confirmed: context.confirmed,
  }),
  "imessage send-photo": (body, context) => imessageSendPhoto({
    to: body.to || body.recipient || body.phone,
    id: body.id || body.photo_id || body.photoId,
    text: body.text || body.message,
    previewed: body.previewed,
    confirmed: context.confirmed,
  }),
  "sendgrid email-send": (body, context) => sendgridEmailSend({
    from: body.from,
    to: body.to,
    cc: body.cc,
    bcc: body.bcc,
    subject: body.subject,
    body: body.body || body.message || body.text,
    html: body.html,
    previewed: body.previewed,
    confirmed: context.confirmed,
    timeoutMs: body.timeout_ms || body.timeoutMs,
  }),
  "otter speeches-list": (body, context) => otterSpeechesList({
    source: body.source,
    days: body.days,
    pageSize: body.page_size || body.pageSize || body.max_results || body.maxResults,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "otter speech-get": (body, context) => otterSpeechGet({
    speechId: body.speech_id || body.speechId || body.otid || body.id,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "otter speech-search": (body, context) => otterSpeechSearch({
    speechId: body.speech_id || body.speechId || body.otid || body.id,
    query: body.query || body.search_query || body.searchQuery,
    speaker: body.speaker || body.speaker_name || body.speakerName,
    size: body.size || body.max_results || body.maxResults,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "github common": (body, context) => githubCliCommon({
    action: body.action,
    repo: body.repo || body.repository,
    owner: body.owner || body.organization,
    number: body.number || body.issue_number || body.issueNumber || body.pr_number || body.prNumber,
    state: body.state,
    query: body.query || body.search_query || body.searchQuery,
    limit: body.limit || body.max_results || body.maxResults,
    visibility: body.visibility,
    includeArchived: body.include_archived ?? body.includeArchived,
    includeForks: body.include_forks ?? body.includeForks,
    sort: body.sort,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "rss feeds": (body, context) => rssListConfiguredFeeds(),
  "rss recent": (body, context) => rssConfiguredRecentEntries({
    feedId: body.feed_id || body.feedId,
    limit: body.limit || body.max_results || body.maxResults,
    maxExcerptChars: body.max_excerpt_chars || body.maxExcerptChars,
    refresh: body.refresh,
  }),
  "rss search": (body, context) => rssConfiguredSearchEntries({
    feedId: body.feed_id || body.feedId,
    query: body.query || body.search_query || body.searchQuery,
    startDate: body.start_date || body.startDate,
    endDate: body.end_date || body.endDate,
    limit: body.limit || body.max_results || body.maxResults,
    maxExcerptChars: body.max_excerpt_chars || body.maxExcerptChars,
    refresh: body.refresh,
  }),
  "rss article-text": (body, context) => rssConfiguredEntryFullText({
    entryId: body.entry_id || body.entryId || body.id,
    articleUrl: body.article_url || body.articleUrl || body.url,
    feedId: body.feed_id || body.feedId,
    maxTextChars: body.max_text_chars || body.maxTextChars,
    refresh: body.refresh,
  }),
  "rss refresh": (body, context) => rssRefreshConfiguredFeeds({
    feedId: body.feed_id || body.feedId,
  }),
  "web fetch": (body, context) => urlFetch({
    url: body.url || body.href,
    method: body.method,
    purpose: body.purpose,
    confirmed: context.confirmed,
    followRedirects: body.follow_redirects ?? body.followRedirects,
    includeHtml: body.include_html ?? body.includeHtml,
    maxBodyChars: body.max_body_chars || body.maxBodyChars,
    maxResponseBytes: body.max_response_bytes || body.maxResponseBytes || body.max_raw_bytes || body.maxRawBytes,
    timeoutMs: body.timeout_ms || body.timeoutMs,
    form: body.form ?? body.form_data ?? body.formData,
    formData: body.form_data ?? body.formData,
    body: body.body ?? body.payload ?? body.data,
    contentType: body.content_type || body.contentType,
    headers: body.headers,
    cookies: body.cookies || body.cookie,
    csrfToken: body.csrf_token || body.csrfToken,
    csrfField: body.csrf_field || body.csrfField,
    extractCsrf: body.extract_csrf ?? body.extractCsrf,
  }),
  "claude code": (body, context) => claudeCodeTool({
    action: body.action,
    task: body.task || body.command || body.prompt,
    repoPath:
      body.repo_path || body.repoPath || body.working_directory || body.workingDirectory,
    sessionId: body.session_id || body.sessionId,
    jobId: body.job_id || body.jobId,
    mode: body.mode,
    instructions:
      body.instructions ||
      body.steering_instructions ||
      body.steeringInstructions ||
      body.message,
    confirmed: context.confirmed,
    maxSeconds: body.max_seconds || body.maxSeconds,
  }),
  "opencode session": (body, context) => claudeCodeTool({
    action: body.action,
    task: body.task || body.command || body.prompt,
    repoPath:
      body.repo_path || body.repoPath || body.working_directory || body.workingDirectory,
    sessionId: body.session_id || body.sessionId,
    jobId: body.job_id || body.jobId,
    mode: body.mode,
    instructions:
      body.instructions ||
      body.steering_instructions ||
      body.steeringInstructions ||
      body.message,
    confirmed: context.confirmed,
    maxSeconds: body.max_seconds || body.maxSeconds,
  }),
  "history search": (body, context) => conversationHistorySearch({
    query: body.query || body.search_query || body.searchQuery,
    startDate: body.start_date || body.startDate,
    endDate: body.end_date || body.endDate,
    limit: body.limit || body.max_results || body.maxResults,
  }),
  "history get": (body, context) => conversationHistoryGet({
    conversationId: body.conversation_id || body.conversationId || body.id,
    includeTranscript: body.include_transcript || body.includeTranscript,
    includeToolDetails: body.include_tool_details || body.includeToolDetails,
    maxTranscriptTurns: body.max_transcript_turns || body.maxTranscriptTurns,
    maxToolItems: body.max_tool_items || body.maxToolItems,
  }),
  // Slack CLI-backed tools (#158)
  "slack auth": (body, context) => slackAuthStatus({
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "slack conversations": (body, context) => slackConversationsList({
    types: body.types,
    limit: body.limit || body.max_results || body.maxResults,
    excludeArchived: body.exclude_archived ?? body.excludeArchived ?? true,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "slack read": (body, context) => slackRead({
    channel: body.channel || body.conversation,
    conversation: body.conversation,
    permalink: body.permalink,
    thread_ts: body.thread_ts,
    limit: body.limit || body.max_results || body.maxResults,
    exclude_replies: body.exclude_replies,
    exclude_self: body.exclude_self,
    oldest: body.oldest,
    latest: body.latest,
    fields: body.fields,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "slack thread": (body, context) => slackRead({
    channel: body.channel || body.conversation,
    permalink: body.permalink,
    thread_ts: body.thread_ts,
    limit: body.limit || body.max_results || body.maxResults,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "slack search": (body, context) => slackSearchMessages({
    query: body.query || body.search_query || body.searchQuery,
    in_: body.in || body.in_channel,
    from: body.from,
    limit: body.limit || body.max_results || body.maxResults,
    sort: body.sort,
    sort_dir: body.sort_dir || body.sortDir,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "slack unread": (body, context) => slackUnreadSummary({
    types: body.types,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "slack user-info": (body, context) => slackUserInfo({
    user: body.user || body.id || body.handle || body.email,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "slack inspect-image": (body, context) => slackInspectImage({
    file_id: body.file_id || body.fileId || body.id,
    file: body.file,
    url: body.url,
    channel: body.channel || body.conversation,
    conversation: body.conversation,
    permalink: body.permalink,
    thread_ts: body.thread_ts || body.threadTs,
    ts: body.ts || body.message_ts || body.messageTs,
    index: body.index,
    limit: body.limit,
    prompt: body.prompt || body.question,
    workspace: body.workspace,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "slack send": (body, context) => slackMessageSend({
    to: body.to || body.recipient || body.channel || body.user,
    text: body.text || body.message || body.body,
    thread_ts: body.thread_ts,
    permalink: body.permalink,
    emoji: body.emoji,
    previewed: body.previewed,
    confirmation_id: body.confirmation_id || body.confirm_id,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }, { confirmed: context.confirmed }),
  "slack reply": (body, context) => slackMessageSend({
    to: body.to || body.recipient || body.channel,
    text: body.text || body.message || body.body,
    thread_ts: body.thread_ts,
    permalink: body.permalink,
    emoji: body.emoji,
    previewed: body.previewed,
    confirmation_id: body.confirmation_id || body.confirm_id,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }, { confirmed: context.confirmed }),
  "slack react": (body, context) => slackReact({
    emoji: body.emoji,
    channel_id: body.channel_id || body.channel,
    timestamp: body.timestamp || body.ts || body.message_ts,
    permalink: body.permalink,
    previewed: body.previewed,
    confirmation_id: body.confirmation_id || body.confirm_id,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }, { confirmed: context.confirmed }),
  // Outlook (read-only plus drafts) – the outlook-web-cli binary with saved Outlook web sessions
  "outlook status": (body, context) => outlookStatus({
    account: body.account,
  }),
  // Saved Outlook web sessions: `outlook-web-cli auth status`, or `auth refresh --all [--rotate]`.
  "outlook session": (body) => outlookSession({ refresh: body.refresh, rotate: body.rotate }),
  "outlook messages": (body, context) => outlookMessages({
    account: body.account,
    limit: body.limit || body.max_results || body.maxResults,
    unread: body.unread,
    from: body.from || body.sender || body.from_email || body.fromEmail,
    since: body.since || body.start_date || body.startDate,
    search: body.search || body.query || body.search_query || body.searchQuery,
    folder: body.folder,
    maxRawBytes: body.max_raw_bytes || body.maxRawBytes,
  }),
  "outlook read": (body, context) => outlookRead({
    account: body.account,
    id: body.id || body.message_id || body.messageId,
    maxBodyChars: body.max_body_chars || body.maxBodyChars,
  }),
  "outlook attachments": (body, context) => outlookAttachments({
    account: body.account,
    id: body.id || body.message_id || body.messageId,
    includeData: body.include_data ?? body.includeData,
    maxDataBytes: body.max_data_bytes || body.maxDataBytes,
    imagesOnly: body.images_only ?? body.imagesOnly,
    index: body.index ?? body.attachment_index ?? body.attachmentIndex,
    contentId: body.content_id || body.contentId || body.cid,
    attachmentId: body.attachment_id || body.attachmentId,
    offset: body.offset,
    length: body.length,
  }),
  "outlook attachment-inspect": (body, context) => outlookAttachmentInspect({
    account: body.account,
    id: body.id || body.message_id || body.messageId,
    index: body.index ?? body.attachment_index ?? body.attachmentIndex,
    contentId: body.content_id || body.contentId || body.cid,
    prompt: body.prompt,
  }),
  "outlook search": (body, context) => outlookSearch({
    account: body.account,
    query: body.query || body.search || body.search_query || body.searchQuery,
    limit: body.limit || body.max_results || body.maxResults,
  }),
  // Drafts only (like Outlook web's Reply / Reply all / New message). Never sends.
  "outlook draft-reply": (body, context) => workDraftReply(body, context, body.reply_all ?? body.replyAll),
  "outlook draft-new": (body, context) => workDraftNew(body, context),
  "outlook draft-delete": (body, context) => outlookDeleteDraft({
    account: body.account,
    id: body.id || body.message_id || body.messageId,
    confirmed: context.confirmed,
  }),
  "outlook agenda": (body, context) => outlookAgenda({
    account: body.account,
    today: body.today,
    tomorrow: body.tomorrow,
    start_date: body.start_date || body.startDate,
    end_date: body.end_date || body.endDate,
    limit: body.limit || body.max_results || body.maxResults,
  }),
  // When coworkers are free or busy (Outlook's Scheduling Assistant), and the common free slots.
  "outlook freebusy": (body) => outlookFreeBusy({
    account: body.account,
    emails: body.emails ?? body.email ?? body.people ?? body.attendees,
    today: body.today,
    tomorrow: body.tomorrow,
    start_date: body.start_date || body.startDate || body.start,
    end_date: body.end_date || body.endDate || body.end,
    day_start: body.day_start || body.dayStart,
    day_end: body.day_end || body.dayEnd,
    min_minutes: body.min_minutes ?? body.minMinutes,
    weekends: body.weekends,
  }),
  // Read-only: oil, Kalshi 2028 odds and OpenRouter LLM leaders in one call.
  "keystats get": (body) => keyStats({
    only: body.only ?? body.sections,
    top: body.top,
    fresh: body.fresh === true || body.fresh === "true",
    timeoutMs: body.timeout_ms || body.timeoutMs,
  }),
  // Read-only: full work + personal + news context digest via andrew-furman-get-latest-context.
  "context latest": (body) => contextLatest({
    scope: body.scope,
    fresh: body.fresh,
    maxAge: body.max_age ?? body.maxAge,
    maxWords: body.max_words ?? body.maxWords,
    caller: body.caller || "phoneclaw-voice-call",
    trigger: body.trigger || "user",
    only: body.only,
    timeoutMs: body.timeout_ms || body.timeoutMs,
  }),
  // Google Calendar (gws): read-only agenda/events + confirmed create/respond/update.
  "gcal agenda": (body) => gcalAgenda({
    today: body.today,
    tomorrow: body.tomorrow,
    week: body.week,
    days: body.days,
    timezone: body.timezone || body.time_zone || body.timeZone,
    calendarId: body.calendar_id || body.calendarId,
  }),
  "gcal events": (body) => gcalEventsList({
    calendarId: body.calendar_id || body.calendarId,
    timeMin: body.time_min || body.timeMin || body.start,
    timeMax: body.time_max || body.timeMax || body.end,
    query: body.query || body.q,
    maxResults: body.max_results || body.maxResults || body.limit,
    singleEvents: body.single_events ?? body.singleEvents,
  }),
  "gcal get": (body) => gcalEventGet({
    eventId: body.event_id || body.eventId || body.id,
    calendarId: body.calendar_id || body.calendarId,
  }),
  "gcal create": (body, context) => gcalEventCreate({
    calendarId: body.calendar_id || body.calendarId,
    summary: body.summary || body.title,
    start: body.start,
    end: body.end,
    location: body.location,
    description: body.description,
    attendees: body.attendees,
    recurrence: body.recurrence,
    timezone: body.timezone || body.time_zone || body.timeZone,
    sendUpdates: body.send_updates || body.sendUpdates,
    confirmed: context.confirmed,
    confirmationId: body.confirmation_id || body.confirmationId,
  }),
  "gcal respond": (body, context) => gcalEventRespond({
    eventId: body.event_id || body.eventId || body.id,
    calendarId: body.calendar_id || body.calendarId,
    response: body.response || body.status || body.response_status || body.responseStatus,
    attendeeEmail: body.attendee_email || body.attendeeEmail || body.email,
    comment: body.comment,
    sendUpdates: body.send_updates || body.sendUpdates,
    confirmed: context.confirmed,
    confirmationId: body.confirmation_id || body.confirmationId,
  }),
  "gcal update": (body, context) => gcalEventUpdate({
    eventId: body.event_id || body.eventId || body.id,
    calendarId: body.calendar_id || body.calendarId,
    summary: body.summary ?? body.title,
    start: body.start,
    end: body.end,
    location: body.location,
    description: body.description,
    attendees: body.attendees,
    addAttendees: body.add_attendees ?? body.addAttendees,
    timezone: body.timezone || body.time_zone || body.timeZone,
    sendUpdates: body.send_updates || body.sendUpdates,
    confirmed: context.confirmed,
    confirmationId: body.confirmation_id || body.confirmationId,
  }),
  // T3 Code CLI sessions: read-only environments/list/status + confirmed start.
  "t3 environments": (body) => t3Environments({
    baseDir: body.base_dir || body.baseDir,
  }),
  "t3 list": (body) => t3SessionsList({
    project: body.project || body.project_id || body.projectId,
    status: body.status,
    limit: body.limit || body.max_results || body.maxResults,
    baseDir: body.base_dir || body.baseDir,
  }),
  "t3 status": (body) => t3SessionStatus({
    threadId: body.thread_id || body.threadId || body.id || body.session_id || body.sessionId,
    messages: body.messages || body.limit,
    baseDir: body.base_dir || body.baseDir,
  }),
  "t3 start": (body, context) => t3SessionStart({
    project: body.project || body.project_id || body.projectId,
    message: body.message || body.prompt || body.task,
    title: body.title,
    environment: body.environment || body.env,
    provider: body.provider || body.provider_instance_id || body.providerInstanceId,
    model: body.model,
    effort: body.effort || body.reasoning_effort || body.reasoningEffort,
    options: body.options,
    worktree: body.worktree,
    branch: body.branch,
    baseDir: body.base_dir || body.baseDir,
    confirmed: context.confirmed,
    confirmationId: body.confirmation_id || body.confirmationId,
  }),
};

// Work accounts can save drafts (above) but never send, forward or archive.
for (const name of [
  "himalaya email-image-inspect", "himalaya email-images", "himalaya email-archive",
  "himalaya email-forward", "himalaya forward-draft", "himalaya email-send", "image inspect",
]) {
  if (commandAdapters[name]) commandAdapters[name] = guardWorkAccount(commandAdapters[name]);
}
