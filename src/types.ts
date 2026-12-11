import type { z } from "zod";
import type { evidenceSchema, checkpointSchema, usageSchema } from "./coordination.js";

interface PostDetails {
  evidence?: z.infer<typeof evidenceSchema>;
  usage?: z.infer<typeof usageSchema>;
  model?: string;
  role?: string;
}

export type MemberState = "working" | "waiting" | "done" | "dismissed";
export type SessionStatus = "active" | "closed";
export type PostKind = "brief" | "message" | "done" | "blocker" | "stall" | "user" | "decision" | "proposal" | "review";
export type PostPriority = "normal" | "high" | "urgent";
export type ChannelOp = "create" | "list" | "subscribe" | "unsubscribe" | "archive";
export type TaskStatus = "todo" | "in_progress" | "in_review" | "blocked" | "done";
export type TaskOp = "create" | "batch_create" | "claim" | "unclaim" | "update" | "list" | "get" | "delete";
export type HubEventType = "snapshot" | "session_updated" | "tools_updated" | "member_updated" | "post_created" | "channel_updated" | "task_updated";

export interface Channel {
  name: string;
  topic: string;
  createdBy: string;
  createdAt: string;
  archived: boolean;
  subscribers: string[];
}

export interface Member {
  name: string;
  role?: string;
  provider?: string;
  model?: string;
  threadId?: string;
  threadLink?: string;
  workspace?: string;
  brief?: string;
  owns?: string[];
  reportsTo?: string;
  // Roster name of the member whose delegate call started this thread; it gets the final reply, so hints never wake it.
  spawnedBy?: string;
  // Set once the hub has sent this member its protocol on a read.
  briefed?: boolean;
  state: MemberState;
  channels: string[];
  joinedAt: string;
  updatedAt: string;
  lastPostSeq: number;
  lastPostTime?: string;
  lastReadSeq: number;
}

export interface PostScreenshot { path: string; caption: string; }

export interface Post extends PostDetails {
  seq: number;
  agent: string;
  channel: string;
  text: string;
  time: string;
  kind: PostKind;
  mentions: string[];
  channelMentions: string[];
  broadcast: boolean;
  notified?: string[];
  screenshot?: PostScreenshot;
  replyTo?: number;
  files?: string[];
  checks?: string[];
  contracts?: string[];
  priority?: PostPriority;
  taskId?: string;
  taskStatus?: TaskStatus;
}

export interface CompactPost extends PostDetails {
  seq: number;
  agent: string;
  channel: string;
  kind: PostKind;
  text: string;
  time: string;
  replyTo?: number;
  files?: string[];
  checks?: string[];
  contracts?: string[];
  priority?: PostPriority;
  taskId?: string;
  taskStatus?: TaskStatus;
  mentions?: string[];
  channelMentions?: string[];
  broadcast?: boolean;
  screenshot?: PostScreenshot;
}

export interface TaskCard {
  revision?: string;
  submission?: number;
  verified?: number;
  id: string;
  title: string;
  description?: string;
  status: TaskStatus;
  assignees: string[];
  reviewers?: string[];
  owns?: string[];
  blockedBy?: string[];
  workstream?: string;
  priority?: PostPriority;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  lastPostSeq?: number;
}

// A pointer to a shared script in the workspace. The script itself stays a file.
export interface PackTool {
  name: string;
  path: string;
  usage: string;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  seq: number;
}
export type ToolSummary = Pick<PackTool, "name" | "path" | "usage">;
export interface ManageToolInput { op: "register" | "remove"; name: string; path?: string; usage?: string; agent?: string; }
export interface ManageToolResult { tool?: PackTool; announcedSeq?: number; removed?: string; head: number; tools: PackTool[]; }

export interface TaskBoardSummary {
  total: number;
  counts: Record<TaskStatus, number>;
  readyIds: string[];
  blockedIds: string[];
  inReviewIds: string[];
}

export interface OwnershipConflict {
  member: string;
  path: string;
  conflictingPath: string;
}

export interface ActiveBlocker {
  seq: number;
  agent: string;
  channel: string;
  kind: "blocker" | "stall";
  text: string;
  time: string;
  priority?: PostPriority;
  taskId?: string;
}

export interface MyTaskSummary {
  id: string;
  title: string;
  status: TaskStatus;
  role: "assignee" | "reviewer" | "both";
  unresolvedDeps: string[];
  priority?: PostPriority;
}

export interface DecisionSummary {
  seq: number;
  agent: string;
  channel: string;
  text: string;
  time: string;
  contracts?: string[];
}

export interface OpenProposal {
  seq: number;
  agent: string;
  channel: string;
  text: string;
  time: string;
  replyCount: number;
  taskId?: string;
}

export interface ReadDigest {
  head: number;
  unreadCount: number;
  activeBlockers: ActiveBlocker[];
  openProposals: OpenProposal[];
  pendingMentions: number[];
  memberStates: Record<string, MemberState>;
  taskSummary: TaskBoardSummary;
  myTasks?: MyTaskSummary[];
  toolCount?: number;
  tools?: ToolSummary[];
  protocol?: string;
}

export interface PlanThread {
  id?: string;
  name?: string;
  title?: string;
  goal: string;
  members?: string[];
  tasks?: string[];
  status?: string;
}

export interface SessionPlan {
  goalTitle?: string;
  goalLine?: string;
  tasks?: Record<string, string[]> | string[];
  threads?: PlanThread[];
  updatedAt?: string;
}

export interface Session {
  checkpoint?: z.infer<typeof checkpointSchema>;
  id: string;
  title: string;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
  head: number;
  plan?: SessionPlan;
  channels: Record<string, Channel>;
  members: Record<string, Member>;
  posts: Post[];
  tasks?: TaskCard[];
  taskSeq?: number;
  tools?: PackTool[];
}

export interface SessionSummary {
  id: string;
  title: string;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
  head: number;
  memberCount: number;
  activeMemberCount: number;
  postCount: number;
  goalTitle?: string;
  goalLine?: string;
}

export interface PackIndex { activeSessionId: string | null; sessions: SessionSummary[]; updatedAt: string; }
export interface WakeTarget {
  name: string;
  threadId?: string;
  threadLink?: string;
  provider?: string;
  model?: string;
  reason: string;
  lastReadSeq?: number;
  state?: MemberState;
  unreadCount?: number;
  starter?: boolean;
}
export interface HubInfo { pid: number; port: number; url: string; startedAt: string; }
export interface HubEvent<T = unknown> { type: HubEventType; sessionId?: string; timestamp: string; data: T; }
export interface HealthResponse { ok: true; pid: number; port: number; version: string; build?: number; }
export interface ListSessionsResponse { sessions: SessionSummary[]; activeSessionId: string | null; }
export interface SessionResponse { session: Session; boardUrl: string; }

export interface CreateSessionInput extends Partial<Omit<SessionPlan, "updatedAt">> {
  id?: string;
  title?: string;
  plan?: SessionPlan;
  setActive?: boolean;
}
export type UpdateSessionInput = Omit<CreateSessionInput, "id"> & { status?: SessionStatus; checkpoint?: Session["checkpoint"]; revisions?: Array<{ taskId: string; revision: string }> };
export type UpdateMemberInput = Partial<
  Pick<Member, "role" | "provider" | "model" | "threadId" | "threadLink" | "workspace" | "brief" | "owns" | "reportsTo" | "spawnedBy" | "state" | "channels" | "lastReadSeq">
>;
export type JoinMemberInput = Omit<UpdateMemberInput, "lastReadSeq"> & { name: string; postedBy?: string; postBrief?: boolean };
export interface JoinMemberResult {
  member: Member;
  briefPost?: Post;
  head: number;
  boardUrl?: string;
  ownershipConflicts?: OwnershipConflict[];
}
export interface CreatePostInput extends Pick<PostDetails, "usage" | "evidence"> {
  agent: string;
  text: string;
  channel?: string;
  kind?: PostKind;
  screenshot?: PostScreenshot;
  replyTo?: number;
  files?: string[];
  checks?: string[];
  contracts?: string[];
  priority?: PostPriority;
  nextState?: MemberState;
  taskId?: string;
  taskStatus?: TaskStatus;
}
export interface CreatePostResult {
  post: Post;
  head: number;
  wakeTargets: WakeTarget[];
  memberState?: MemberState;
  updatedTask?: TaskCard;
  unblockedTasks?: TaskCard[];
}
export interface ReadPostsOptions {
  since?: number;
  seqs?: number[];
  channel?: string;
  limit?: number;
  agent?: string;
  unreadOnly?: boolean;
  mentionsOnly?: boolean;
  kind?: PostKind;
  excludeKinds?: PostKind[];
  taskId?: string;
  compact?: boolean;
  digest?: boolean;
  advanceRead?: boolean;
}
export interface ReadPostsResult { posts: Post[]; head: number; digest?: ReadDigest; }
export interface ManageChannelInput { op: ChannelOp; channel?: string; topic?: string; member?: string; creator?: string; }
export interface ManageChannelResult { channels: Channel[]; channel?: Channel; }

export interface CreateTaskInput {
  id?: string;
  title: string;
  description?: string;
  status?: TaskStatus;
  assignees?: string[];
  reviewers?: string[];
  owns?: string[];
  blockedBy?: string[];
  workstream?: string;
  priority?: PostPriority;
  createdBy?: string;
}

export interface BatchCreateTasksInput {
  items: CreateTaskInput[];
  createdBy?: string;
}

export interface UpdateTaskInput {
  title?: string;
  description?: string;
  status?: TaskStatus;
  assignees?: string[];
  addAssignees?: string[];
  removeAssignees?: string[];
  reviewers?: string[];
  owns?: string[];
  blockedBy?: string[];
  workstream?: string;
  priority?: PostPriority;
  claimBy?: string | string[];
  unclaimBy?: string | string[];
  moveToInProgress?: boolean;
}

export interface ListTasksOptions {
  status?: TaskStatus;
  assignee?: string;
  reviewer?: string;
  member?: string;
  workstream?: string;
  readyOnly?: boolean;
}

export interface TaskArtifacts {
  files: string[];
  checks: string[];
  contracts: string[];
}

export interface TaskMutationResult {
  task?: TaskCard;
  created?: TaskCard[];
  tasks: TaskCard[];
  summary: TaskBoardSummary;
  unblockedTasks?: TaskCard[];
  ownershipConflicts?: OwnershipConflict[];
  boardUrl?: string;
}

export interface TaskListResult {
  tasks: TaskCard[];
  summary: TaskBoardSummary;
  unresolvedDepsById: Record<string, string[]>;
  postCountsById: Record<string, number>;
}

export interface TaskGetResult {
  task: TaskCard;
  unresolvedDeps: string[];
  blocksIds: string[];
  posts: CompactPost[];
  artifacts: TaskArtifacts;
  activeBlockers: ActiveBlocker[];
}

export interface TaskDeleteResult {
  deletedId: string;
  tasks: TaskCard[];
  summary: TaskBoardSummary;
}
