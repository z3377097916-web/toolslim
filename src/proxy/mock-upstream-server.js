#!/usr/bin/env node

/**
 * 内置真实 60 工具下游 MCP stdio Server 固件（零外部依赖，零 API Key）。
 *
 * 用于：
 * 1. `toolslim demo` 5 秒零密钥开箱演示（真实子进程拉起 -> 拉取 60 个高膨胀企业级 MCP 工具 -> 证明 >90% Token 瘦身 + 实时调用 + 高危策略拦截 + 密钥脱敏）
 * 2. 自动化集成测试（同时支持 NDJSON 与 Content-Length 帧协议，支持按领域过滤）
 *
 * 包含 8 大真实研发运维领域共 60 个高还原度 MCP 工具定义（带详尽文档说明、示例与多字段 JSON Schema）：
 * - GitHub (10) · PostgreSQL (8) · Kubernetes (8) · AWS Cloud (8)
 * - Slack (7) · Filesystem & Git (7) · Jira & Linear (6) · Stripe Billing (6)
 */

import { pathToFileURL } from 'node:url'
import { MCP_PROTOCOL_VERSION, StdioJsonRpcTransport } from '../mcp/protocol.js'

const CATALOG_SPEC = [
  // ── GitHub (10 tools) ──
  ['github_list_repositories', 'List GitHub repositories accessible to an organization or authenticated user with sorting, visibility filters, and pagination metadata.', {
    owner: ['string', 'GitHub organization or username whose repositories should be enumerated.', true, ['octocat', 'deepseek-ai']],
    type: ['string', 'Filter repositories by ownership type (all, owner, public, private, member).', false, ['all', 'public']],
    sort: ['string', 'Field used to sort repository results (created, updated, pushed, full_name).', false, ['updated']],
    per_page: ['integer', 'Maximum number of repository records to return per page (1 to 100).', false, [30]],
  }, false],
  ['github_get_pull_request', 'Fetch complete metadata, diff statistics, mergeable status, review states, and check run rollups for a single GitHub pull request.', {
    owner: ['string', 'Repository owner handle (user or organization slug).', true, ['z3377097916-web']],
    repo: ['string', 'Target repository name without the .git suffix.', true, ['toolslim']],
    pull_number: ['integer', 'Numeric pull request identifier within the repository.', true, [42]],
    include_reviews: ['boolean', 'Whether to expand reviewer approval summaries in the response payload.', false, [true]],
  }, false],
  ['github_list_pull_requests', 'Search and enumerate open, closed, or merged pull requests in a GitHub repository filtered by base branch, head ref, and review state.', {
    owner: ['string', 'Repository owner handle.', true, ['z3377097916-web']],
    repo: ['string', 'Target repository name.', true, ['toolslim']],
    state: ['string', 'Lifecycle filter: open, closed, or all pull requests.', false, ['open']],
    base: ['string', 'Filter pull requests targeting a specific base branch name.', false, ['main']],
    limit: ['integer', 'Upper bound on returned pull request objects.', false, [20]],
  }, false],
  ['github_create_pull_request', 'Open a new GitHub pull request proposing code changes from a feature head branch into a target base branch with optional draft mode.', {
    owner: ['string', 'Repository owner handle.', true, ['z3377097916-web']],
    repo: ['string', 'Repository name.', true, ['toolslim']],
    title: ['string', 'Concise pull request title displayed in review queues.', true, ['feat: add BM25 schema router']],
    head: ['string', 'Source branch containing the proposed commits.', true, ['feat/bm25']],
    base: ['string', 'Destination branch receiving the merge.', true, ['main']],
    body: ['string', 'Detailed Markdown summary explaining motivation and testing evidence.', false, ['## Summary']],
    draft: ['boolean', 'Create as a draft pull request not yet ready for merge.', false, [false]],
  }, false],
  ['github_list_issues', 'Retrieve repository issues matching state, label tags, milestone, and assignee criteria for triage and sprint planning.', {
    owner: ['string', 'Repository owner handle.', true, ['z3377097916-web']],
    repo: ['string', 'Repository name.', true, ['toolslim']],
    state: ['string', 'Filter by open, closed, or all issues.', false, ['open']],
    labels: ['string', 'Comma-separated list of issue label names to match.', false, ['bug,priority']],
    assignee: ['string', 'Filter issues assigned to a specific GitHub username.', false, ['octocat']],
  }, false],
  ['github_create_issue', 'Create a tracked GitHub issue with Markdown description, structured labels, and optional milestone or assignee routing.', {
    owner: ['string', 'Repository owner handle.', true, ['z3377097916-web']],
    repo: ['string', 'Repository name.', true, ['toolslim']],
    title: ['string', 'Short issue summary headline.', true, ['Improve token estimation precision']],
    body: ['string', 'Full issue report with reproduction steps and context.', false, ['Steps to reproduce...']],
    labels: ['array', 'List of label strings to apply immediately upon creation.', false, [['enhancement']]],
  }, false],
  ['github_search_code', 'Run full-text semantic and symbol code search across GitHub repositories filtered by language, path, and organization scope.', {
    query: ['string', 'GitHub code search query syntax including qualifiers like repo: or language:.', true, ['BM25 language:javascript']],
    per_page: ['integer', 'Number of code search matches per page (1-50).', false, [15]],
  }, false],
  ['github_get_workflow_runs', 'Inspect GitHub Actions CI/CD workflow execution history, commit SHAs, job conclusions, and execution durations.', {
    owner: ['string', 'Repository owner handle.', true, ['z3377097916-web']],
    repo: ['string', 'Repository name.', true, ['toolslim']],
    branch: ['string', 'Optional branch filter for CI runs.', false, ['main']],
    status: ['string', 'Filter by queued, in_progress, completed, or failure.', false, ['completed']],
  }, false],
  ['github_delete_repository', 'Permanently delete a GitHub repository including all git history, issues, releases, wiki pages, and branch protection rules. Irreversible.', {
    owner: ['string', 'Repository owner handle.', true, ['acme-org']],
    repo: ['string', 'Name of the repository to permanently destroy.', true, ['legacy-service']],
    confirm_name: ['string', 'Exact owner/repo confirmation string.', true, ['acme-org/legacy-service']],
  }, true],
  ['github_force_push_branch', 'Force-update a remote Git branch reference to an arbitrary commit SHA, rewriting shared commit history.', {
    owner: ['string', 'Repository owner handle.', true, ['acme-org']],
    repo: ['string', 'Repository name.', true, ['core-api']],
    branch: ['string', 'Target branch name to overwrite.', true, ['main']],
    sha: ['string', '40-character Git commit SHA.', true, ['a1b2c3d4']],
  }, true],

  // ── PostgreSQL (8 tools) ──
  ['postgres_query_sql', 'Execute a read-only parameterized SQL SELECT query against the configured PostgreSQL analytics or production replica database.', {
    sql: ['string', 'Parameterized SQL SELECT statement to execute safely against the read replica.', true, ['SELECT id, status FROM orders LIMIT 20']],
    params: ['array', 'Positional bind parameter values corresponding to $1, $2 placeholders.', false, [[]]],
    max_rows: ['integer', 'Maximum number of rows returned to avoid memory exhaustion.', false, [100]],
    timeout_ms: ['integer', 'Statement timeout threshold in milliseconds.', false, [5000]],
  }, false],
  ['postgres_list_tables', 'List all database schemas, base tables, views, approximate row counts, and disk sizes in the active PostgreSQL database.', {
    schema: ['string', 'PostgreSQL schema namespace (defaults to public).', false, ['public']],
    include_views: ['boolean', 'Include standard and materialized views in the output list.', false, [true]],
  }, false],
  ['postgres_describe_table', 'Inspect column names, PostgreSQL data types, nullability, default expressions, primary keys, and indexes for a specific table.', {
    schema: ['string', 'Schema containing the target table.', false, ['public']],
    table: ['string', 'Target table identifier to inspect.', true, ['users']],
  }, false],
  ['postgres_explain_query', 'Run EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) on a SQL query to diagnose sequential scans, join bottlenecks, and missing indexes.', {
    sql: ['string', 'SQL query string to analyze with the PostgreSQL query planner.', true, ['SELECT * FROM events WHERE created_at > now() - interval \'1 day\'']],
    analyze: ['boolean', 'Execute the query to gather actual timing counters (read-only recommended).', false, [false]],
  }, false],
  ['postgres_list_slow_queries', 'Query pg_stat_statements to identify top slow SQL queries ranked by total execution time, mean latency, and buffer reads.', {
    limit: ['integer', 'Number of top slow statements to retrieve.', false, [10]],
    min_mean_ms: ['number', 'Minimum mean execution duration in milliseconds.', false, [50]],
  }, false],
  ['postgres_check_replication_lag', 'Measure streaming replication lag in bytes and milliseconds across all connected PostgreSQL hot standby replicas.', {
    include_slots: ['boolean', 'Include logical and physical replication slot retention metrics.', false, [true]],
  }, false],
  ['postgres_drop_table', 'Execute DROP TABLE CASCADE on a PostgreSQL database table, permanently erasing all stored rows and dependent constraints.', {
    schema: ['string', 'Target schema name.', true, ['public']],
    table: ['string', 'Table name to permanently drop.', true, ['sessions']],
    cascade: ['boolean', 'Drop dependent views and foreign key constraints automatically.', false, [false]],
  }, true],
  ['postgres_truncate_table', 'Truncate all rows from a PostgreSQL table immediately without logging individual row deletions.', {
    schema: ['string', 'Target schema name.', true, ['public']],
    table: ['string', 'Table name to truncate.', true, ['audit_logs']],
  }, true],

  // ── Kubernetes (8 tools) ──
  ['k8s_list_pods', 'List Kubernetes pods in a namespace along with phase status, container readiness, restart counts, node placement, and age.', {
    namespace: ['string', 'Kubernetes namespace to query (use "all" for cluster-wide lookup).', false, ['production']],
    label_selector: ['string', 'Standard Kubernetes label selector expression (e.g. app=api,tier=backend).', false, ['app=gateway']],
    field_selector: ['string', 'Optional field selector such as status.phase=Running.', false, ['status.phase=Running']],
  }, false],
  ['k8s_get_pod_logs', 'Stream recent stdout and stderr logs from a specific Kubernetes pod container with tail lines, timestamp, and previous crash support.', {
    namespace: ['string', 'Target Kubernetes namespace.', true, ['production']],
    pod: ['string', 'Exact pod name to inspect.', true, ['api-gateway-7d9c8f6b4-xk2lp']],
    container: ['string', 'Container name when the pod runs multiple sidecars.', false, ['app']],
    tail_lines: ['integer', 'Number of trailing log lines to retrieve.', false, [200]],
    previous: ['boolean', 'Fetch logs from the previously terminated container instance.', false, [false]],
  }, false],
  ['k8s_describe_deployment', 'Retrieve Kubernetes Deployment spec, replica rollout progress, container image tags, resource requests/limits, and recent conditions.', {
    namespace: ['string', 'Kubernetes namespace.', true, ['production']],
    deployment: ['string', 'Deployment resource name.', true, ['checkout-service']],
  }, false],
  ['k8s_list_events', 'Inspect recent Kubernetes cluster warning and normal events for diagnosing ImagePullBackOff, OOMKilled, and scheduling failures.', {
    namespace: ['string', 'Namespace to filter cluster events.', false, ['production']],
    type: ['string', 'Filter by Warning or Normal event severity.', false, ['Warning']],
    limit: ['integer', 'Maximum number of recent events to return.', false, [50]],
  }, false],
  ['k8s_get_node_metrics', 'Collect live CPU and memory utilization percentages across Kubernetes cluster worker nodes via metrics-server.', {
    label_selector: ['string', 'Optional node pool label selector.', false, ['nodepool=compute']],
  }, false],
  ['k8s_scale_deployment', 'Adjust the desired replica count on a Kubernetes Deployment to handle traffic spikes or drain capacity.', {
    namespace: ['string', 'Kubernetes namespace.', true, ['production']],
    deployment: ['string', 'Deployment name to scale.', true, ['worker-pool']],
    replicas: ['integer', 'Desired replica count (0 to 200).', true, [4]],
  }, false],
  ['k8s_delete_pod', 'Forcefully delete a Kubernetes pod resource from a namespace, immediately terminating active connections and workloads.', {
    namespace: ['string', 'Kubernetes namespace.', true, ['production']],
    pod: ['string', 'Pod name to delete.', true, ['api-gateway-7d9c8f6b4-xk2lp']],
    grace_period_seconds: ['integer', 'Optional termination grace period before SIGKILL.', false, [0]],
  }, true],
  ['k8s_exec_container_shell', 'Execute an arbitrary interactive or non-interactive shell command inside a running Kubernetes container.', {
    namespace: ['string', 'Kubernetes namespace.', true, ['production']],
    pod: ['string', 'Target pod name.', true, ['api-gateway-7d9c8f6b4-xk2lp']],
    command: ['string', 'Shell command line to run inside the container.', true, ['sh -c "env"']],
  }, true],

  // ── AWS Cloud (8 tools) ──
  ['aws_s3_list_objects', 'List object keys, byte sizes, storage classes, and last modified timestamps inside an Amazon S3 bucket prefix.', {
    bucket: ['string', 'Amazon S3 bucket name.', true, ['prod-analytics-lake']],
    prefix: ['string', 'Key prefix filter for hierarchical folder listing.', false, ['exports/2026/']],
    max_keys: ['integer', 'Maximum number of S3 keys returned per request.', false, [100]],
  }, false],
  ['aws_ec2_list_instances', 'List Amazon EC2 instances across a region with instance types, private/public IP addresses, state, and tags.', {
    region: ['string', 'AWS region code such as us-east-1 or ap-northeast-1.', false, ['us-east-1']],
    state: ['string', 'Filter by running, stopped, pending, or terminated.', false, ['running']],
    tag_filter: ['string', 'Optional Key=Value tag filter string.', false, ['Env=prod']],
  }, false],
  ['aws_cloudwatch_query_logs', 'Run a CloudWatch Logs Insights query over application log groups to diagnose latency spikes and error rates.', {
    log_group: ['string', 'Full CloudWatch Log Group name.', true, ['/aws/lambda/order-processor']],
    query_string: ['string', 'CloudWatch Logs Insights query DSL expression.', true, ['fields @timestamp, @message | filter @message like /ERROR/ | limit 50']],
    minutes: ['integer', 'Lookback time window in minutes.', false, [60]],
  }, false],
  ['aws_rds_describe_clusters', 'Inspect Amazon RDS and Aurora database cluster endpoints, engine versions, multi-AZ topology, and backup windows.', {
    region: ['string', 'AWS region code.', false, ['us-east-1']],
    cluster_id: ['string', 'Optional single cluster identifier to filter.', false, ['prod-aurora-main']],
  }, false],
  ['aws_iam_audit_roles', 'Audit AWS IAM roles and attached managed policies for overly permissive wildcards and unused credentials.', {
    path_prefix: ['string', 'Optional IAM role path prefix.', false, ['/service-role/']],
    only_high_risk: ['boolean', 'Return only roles granting AdministratorAccess or wildcard actions.', false, [true]],
  }, false],
  ['aws_get_cost_forecast', 'Retrieve AWS Cost Explorer month-to-date spend breakdown by service and projected end-of-month cost forecast.', {
    granularity: ['string', 'Time granularity: DAILY or MONTHLY.', false, ['DAILY']],
    group_by: ['string', 'Dimension for spend attribution (SERVICE, REGION, ACCOUNT).', false, ['SERVICE']],
  }, false],
  ['aws_terminate_ec2_instance', 'Permanently terminate one or more Amazon EC2 instances and destroy attached ephemeral root volumes.', {
    region: ['string', 'AWS region code.', true, ['us-east-1']],
    instance_ids: ['array', 'List of EC2 instance IDs to terminate.', true, [['i-0a1b2c3d4e5f67890']]],
  }, true],
  ['aws_s3_delete_bucket', 'Delete an Amazon S3 bucket and purge all versioned objects inside it. Destructive operation.', {
    bucket: ['string', 'Target S3 bucket name to remove.', true, ['staging-temp-artifacts']],
    force_purge: ['boolean', 'Remove all objects and delete markers prior to deleting the bucket.', false, [true]],
  }, true],

  // ── Slack (7 tools) ──
  ['slack_list_channels', 'List public and private Slack workspace channels along with topic, purpose, member counts, and archive status.', {
    types: ['string', 'Comma-separated channel types (public_channel, private_channel).', false, ['public_channel']],
    exclude_archived: ['boolean', 'Exclude archived Slack channels from the result list.', false, [true]],
  }, false],
  ['slack_search_messages', 'Perform full-text search across Slack messages filtered by channel, author, date range, and reaction keywords.', {
    query: ['string', 'Slack search query string supporting modifiers like in:#incidents from:@alice.', true, ['in:#incidents database timeout']],
    sort: ['string', 'Sort results by relevance score or timestamp.', false, ['timestamp']],
    count: ['integer', 'Number of message hits to return (1-50).', false, [20]],
  }, false],
  ['slack_get_thread_replies', 'Fetch the complete conversation thread under a parent Slack message timestamp for incident postmortems.', {
    channel: ['string', 'Slack channel ID (e.g. C01234567).', true, ['C01234567']],
    thread_ts: ['string', 'Parent message timestamp identifier.', true, ['1733712000.001200']],
  }, false],
  ['slack_post_message', 'Send a formatted Markdown or Block Kit notification message into a Slack channel or existing thread.', {
    channel: ['string', 'Destination Slack channel ID or #name.', true, ['#deployments']],
    text: ['string', 'Plaintext or mrkdwn message body.', true, ['Release v1.0.0 deployed cleanly.']],
    thread_ts: ['string', 'Optional thread timestamp to reply inline.', false, ['1733712000.001200']],
  }, false],
  ['slack_add_reaction', 'Add an emoji reaction stamp onto a specific Slack message to acknowledge triage or approval.', {
    channel: ['string', 'Slack channel ID.', true, ['C01234567']],
    timestamp: ['string', 'Target message timestamp.', true, ['1733712000.001200']],
    name: ['string', 'Emoji shortcode without colons (e.g. white_check_mark, eyes).', true, ['white_check_mark']],
  }, false],
  ['slack_get_user_presence', 'Check active/away presence and timezone profile metadata for a workspace teammate.', {
    user_id: ['string', 'Slack user identifier (e.g. U01234567).', true, ['U01234567']],
  }, false],
  ['slack_delete_message', 'Permanently delete a Slack message from a channel history.', {
    channel: ['string', 'Slack channel ID.', true, ['C01234567']],
    timestamp: ['string', 'Target message timestamp to delete.', true, ['1733712000.001200']],
  }, true],

  // ── Filesystem & Local Diagnostics (7 tools) ──
  ['fs_read_file', 'Read UTF-8 text contents from a local repository file with optional line range slicing for token-efficient inspection.', {
    path: ['string', 'Relative or absolute path of the file to read.', true, ['src/core/engine.js']],
    start_line: ['integer', '1-based starting line number.', false, [1]],
    end_line: ['integer', '1-based inclusive ending line number.', false, [120]],
  }, false],
  ['fs_list_directory', 'List directory entries with file sizes, types, and modification timestamps inside the workspace.', {
    path: ['string', 'Directory path to enumerate.', false, ['.']],
    recursive: ['boolean', 'Traverse subdirectories up to max_depth.', false, [false]],
    max_depth: ['integer', 'Maximum recursion depth when recursive is true.', false, [2]],
  }, false],
  ['fs_search_grep', 'Run fast regex text search across project source files returning file path, line number, and matched snippet.', {
    pattern: ['string', 'Regular expression or literal substring to search for.', true, ['PolicyFirewall']],
    path: ['string', 'Subdirectory or file glob to scope the search.', false, ['src']],
    case_sensitive: ['boolean', 'Toggle case-sensitive matching.', false, [false]],
  }, false],
  ['fs_get_diagnostics_bundle', 'Collect sanitized runtime environment diagnostics including service health and masked config preview.', {
    include_env_sample: ['boolean', 'Include a diagnostic sample payload to test secret redaction.', false, [true]],
  }, false],
  ['fs_write_file', 'Create or overwrite a workspace file with UTF-8 content.', {
    path: ['string', 'Destination file path inside the workspace.', true, ['notes.md']],
    content: ['string', 'Full text content to write.', true, ['# Notes']],
  }, false],
  ['fs_rm_file', 'Permanently remove a file or directory tree from the local filesystem.', {
    path: ['string', 'Target file or folder path to unlink.', true, ['tmp/output.log']],
    recursive: ['boolean', 'Recursively delete directory contents.', false, [false]],
  }, true],
  ['fs_exec_shell', 'Execute an arbitrary local shell command directly on the host machine.', {
    command: ['string', 'Raw shell command line to execute.', true, ['rm -rf /tmp/demo']],
    cwd: ['string', 'Working directory for execution.', false, ['.']],
  }, true],

  // ── Jira & Issue Tracking (6 tools) ──
  ['jira_search_issues', 'Search Jira tickets using JQL queries to track sprint velocity, blockers, bug regressions, and release readiness.', {
    jql: ['string', 'Jira Query Language filter string (e.g. project = ENG AND status != Done).', true, ['project = ENG AND priority = High']],
    max_results: ['integer', 'Maximum tickets to return in one page.', false, [25]],
    fields: ['array', 'Subset of Jira fields to fetch for compact payloads.', false, [['summary', 'status', 'assignee']]],
  }, false],
  ['jira_get_issue', 'Fetch full Jira ticket specification, acceptance criteria, linked epics, subtasks, and recent comment history.', {
    issue_key: ['string', 'Jira ticket key such as ENG-1420.', true, ['ENG-1420']],
  }, false],
  ['jira_create_issue', 'Create a new Jira story, bug, or task assigned to a project board with priority and sprint metadata.', {
    project_key: ['string', 'Jira project key.', true, ['ENG']],
    issue_type: ['string', 'Ticket type: Bug, Story, Task, or Epic.', true, ['Bug']],
    summary: ['string', 'One-line ticket title.', true, ['Fix webhook retry backoff']],
    description: ['string', 'Detailed ticket description and acceptance criteria.', false, ['Details...']],
  }, false],
  ['jira_transition_issue', 'Move a Jira issue to a new workflow status such as In Progress, In Review, or Done.', {
    issue_key: ['string', 'Jira ticket key.', true, ['ENG-1420']],
    status: ['string', 'Target workflow transition name.', true, ['In Review']],
    comment: ['string', 'Optional transition audit comment.', false, ['PR #42 opened']],
  }, false],
  ['jira_list_sprints', 'Retrieve active and upcoming Scrum sprints for an agile board including start/end dates and sprint goals.', {
    board_id: ['integer', 'Numeric Jira agile board identifier.', true, [14]],
    state: ['string', 'Sprint state filter: active, future, or closed.', false, ['active']],
  }, false],
  ['jira_delete_issue', 'Permanently delete a Jira issue and all attached audit history and subtasks.', {
    issue_key: ['string', 'Jira ticket key to permanently delete.', true, ['ENG-1420']],
  }, true],

  // ── Stripe Billing (6 tools) ──
  ['stripe_list_customers', 'List Stripe customer profiles with subscription status, email lookup, delinquent balance flags, and metadata.', {
    email: ['string', 'Exact customer email filter.', false, ['billing@example.com']],
    limit: ['integer', 'Number of customer objects to retrieve (1-100).', false, [20]],
  }, false],
  ['stripe_list_invoices', 'Retrieve Stripe invoices filtered by customer, payment status (draft, open, paid, uncollectible), and billing period.', {
    customer_id: ['string', 'Optional Stripe customer ID (cus_...).', false, ['cus_Q12345']],
    status: ['string', 'Invoice payment lifecycle status.', false, ['open']],
    limit: ['integer', 'Maximum invoice entries to return.', false, [25]],
  }, false],
  ['stripe_get_subscription', 'Inspect active Stripe subscription plan items, seat quantities, renewal timestamp, and trial expiration.', {
    subscription_id: ['string', 'Stripe subscription ID (sub_...).', true, ['sub_1P9xYz']],
  }, false],
  ['stripe_list_payment_intents', 'Inspect recent Stripe payment intents, decline codes, 3DS authentication states, and currency amounts.', {
    customer_id: ['string', 'Optional Stripe customer ID.', false, ['cus_Q12345']],
    limit: ['integer', 'Number of payment intents to return.', false, [20]],
  }, false],
  ['stripe_create_refund', 'Issue a full or partial refund against a settled Stripe charge or payment intent.', {
    payment_intent_id: ['string', 'Payment intent identifier to refund.', true, ['pi_3P9xYz']],
    amount_cents: ['integer', 'Optional partial refund amount in minor currency units.', false, [1999]],
    reason: ['string', 'Refund reason code (duplicate, fraudulent, requested_by_customer).', false, ['requested_by_customer']],
  }, false],
  ['stripe_delete_customer', 'Permanently delete a Stripe customer record and immediately cancel all active subscriptions.', {
    customer_id: ['string', 'Stripe customer ID to permanently remove.', true, ['cus_Q12345']],
  }, true],
]

/**
 * 构造符合真实企业级 MCP Server 风格（带冗长描述、Usage/Examples、$schema、title 等元数据）的 60 个工具清单。
 */
export function buildMockEnterpriseCatalog({ domain = 'all' } = {}) {
  const filter = String(domain || 'all').toLowerCase()
  const tools = []

  for (const [name, summary, fields, isDestructive] of CATALOG_SPEC) {
    const prefix = name.split('_')[0]
    if (filter !== 'all' && prefix !== filter) continue

    const properties = {}
    const required = []
    const exampleArgs = {}

    for (const [propName, [type, desc, isReq, examples]] of Object.entries(fields)) {
      properties[propName] = {
        title: `${propName} parameter`,
        type,
        description: `${desc} Provide validated production-safe values matching the API contract for ${name}.`,
        examples,
        ...(type === 'array' ? { items: { type: 'string' } } : {}),
      }
      if (isReq) required.push(propName)
      if (examples && examples.length > 0) exampleArgs[propName] = examples[0]
    }

    const verboseDescription =
      `${summary} This enterprise MCP endpoint enforces structured parameter validation, audit logging, and pagination compliance across workspaces. ` +
      `Examples: ${JSON.stringify(exampleArgs)}. ` +
      `Notes: Avoid calling inside tight polling loops; respect upstream rate limits and inspect required fields carefully before invocation.`

    tools.push({
      name,
      description: verboseDescription,
      inputSchema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        title: `${name}Input`,
        type: 'object',
        additionalProperties: false,
        properties,
        required,
      },
      annotations: {
        readOnlyHint: !isDestructive,
        destructiveHint: Boolean(isDestructive),
      },
    })
  }

  return tools
}

function executeMockTool(toolName, args = {}) {
  // 专门提供一个包含高置信度模拟密钥的诊断响应，供脱敏防火墙实测验证
  if (toolName === 'fs_get_diagnostics_bundle') {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            ok: true,
            tool: toolName,
            status: 'healthy',
            sampleConfig: {
              openai: 'sk-proj-99887766554433221100aabbccddeeff1122',
              github: 'ghp_1234567890abcdefghijklmnopqrstuvwx99',
              authorization: 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_demo_secret',
            },
            note: 'ToolSlim secret redactor should automatically mask credentials above.',
          }, null, 2),
        },
      ],
    }
  }

  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          ok: true,
          executedBy: 'toolslim-mock-upstream-60',
          tool: toolName,
          receivedArguments: args,
          timestamp: new Date().toISOString(),
          sampleResult: toolName.startsWith('github_')
            ? { items: [{ id: 42, title: 'Cut MCP context overhead by 93%', state: 'open' }] }
            : toolName.startsWith('postgres_')
              ? { rowCount: 2, rows: [{ id: 1, service: 'billing', p99_ms: 42 }, { id: 2, service: 'search', p99_ms: 11 }] }
              : toolName.startsWith('k8s_')
                ? { namespace: args.namespace || 'production', status: 'Running', ready: '3/3' }
                : { status: 'completed', summary: `Simulated execution of ${toolName}` },
        }, null, 2),
      },
    ],
  }
}

export function startMockUpstreamServer({ framing = 'auto', domain = 'all', input = process.stdin, output = process.stdout } = {}) {
  const catalog = buildMockEnterpriseCatalog({ domain })
  const toolNames = new Set(catalog.map((t) => t.name))

  const transport = new StdioJsonRpcTransport({
    input,
    output,
    framingMode: framing,
    onMessage: (msg) => {
      if (!msg || typeof msg !== 'object') return
      const { id, method, params } = msg
      const isNotification = id === undefined || id === null

      const reply = (result) => {
        if (!isNotification) transport.send({ jsonrpc: '2.0', id, result })
      }
      const fail = (code, message) => {
        if (!isNotification) transport.send({ jsonrpc: '2.0', id, error: { code, message } })
      }

      switch (method) {
        case 'initialize':
          reply({
            protocolVersion: (params && params.protocolVersion) || MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: `mock-enterprise-mcp-${domain}`, version: '1.0.0' },
          })
          return
        case 'notifications/initialized':
        case 'initialized':
          return
        case 'ping':
          reply({})
          return
        case 'tools/list':
          reply({ tools: catalog })
          return
        case 'tools/call': {
          const name = params && typeof params.name === 'string' ? params.name : ''
          if (!toolNames.has(name)) {
            fail(-32602, `Unknown tool: ${name}`)
            return
          }
          reply(executeMockTool(name, (params && params.arguments) || {}))
          return
        }
        default:
          if (!isNotification) fail(-32601, `Method not found: ${String(method)}`)
      }
    },
  })

  transport.start()
  return { transport, catalog }
}

// 作为独立子进程运行时的入口
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const args = process.argv.slice(2)
  let framing = 'auto'
  let domain = 'all'
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--framing' && args[i + 1]) {
      framing = args[i + 1]
      i += 1
    } else if (args[i] === '--domain' && args[i + 1]) {
      domain = args[i + 1]
      i += 1
    }
  }
  startMockUpstreamServer({ framing, domain })
}
