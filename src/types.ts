export type MemberState = "working" | "waiting" | "done" | "dismissed";

export type SessionStatus = "active" | "closed";

export type PostKind = "brief" | "message" | "done" | "blocker" | "stall" | "user";

export type ChannelOp = "create" | "list" | "subscribe" | "unsubscribe" | "archive";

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
  state: MemberState;
  channels: string[];
  joinedAt: string;
  updatedAt: string;
  lastPostSeq: number;
  lastPostTime?: string;
  lastReadSeq: number;
}

export interface PostScreenshot {
  path: string;
  caption: string;
}

export interface Post {
  seq: number;
  agent: string;
  channel: string;
  text: string;
  time: string;
  kind: PostKind;
  mentions: string[];
  channelMentions: string[];
  broadcast: boolean;
  screenshot?: PostScreenshot;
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

export interface PackIndex {
  activeSessionId: string | null;
  sessions: SessionSummary[];
  updatedAt: string;
}

export interface WakeTarget {
  name: string;
  threadId?: string;
  threadLink?: string;
  provider?: string;
  model?: string;
  reason: string;
}

export interface HubInfo {
  pid: number;
  port: number;
  url: string;
  startedAt: string;
}

export type HubEventType =
  | "snapshot"
  | "session_updated"
  | "member_updated"
  | "post_created"
  | "channel_updated";

export interface HubEvent<T = unknown> {
  type: HubEventType;
  sessionId?: string;
  timestamp: string;
  data: T;
}

// --- Store & Hub REST DTOs ---

export interface HealthResponse {
  ok: true;
  pid: number;
  port: number;
  version: string;
}

export interface ErrorResponse {
  error: string;
  statusCode?: number;
}

export interface ListSessionsResponse {
  sessions: SessionSummary[];
  activeSessionId: string | null;
}

export interface CreateSessionInput {
  id?: string;
  title?: string;
  goalTitle?: string;
  goalLine?: string;
  plan?: SessionPlan;
  tasks?: Record<string, string[]> | string[];
  threads?: PlanThread[];
  setActive?: boolean;
}

export interface CreateSessionResponse {
  session: Session;
  boardUrl: string;
}

export interface GetSessionResponse {
  session: Session;
  boardUrl: string;
}

export interface UpdateSessionInput {
  title?: string;
  status?: SessionStatus;
  plan?: SessionPlan;
  goalTitle?: string;
  goalLine?: string;
  tasks?: Record<string, string[]> | string[];
  threads?: PlanThread[];
  setActive?: boolean;
}

export interface UpdateSessionResponse {
  session: Session;
}

export interface JoinMemberInput {
  name: string;
  role?: string;
  provider?: string;
  model?: string;
  threadId?: string;
  threadLink?: string;
  workspace?: string;
  brief?: string;
  state?: MemberState;
  channels?: string[];
  postedBy?: string;
}

export interface JoinMemberResult {
  member: Member;
  briefPost?: Post;
  head: number;
}

export interface JoinMemberResponse extends JoinMemberResult {
  boardUrl: string;
}

export interface UpdateMemberInput {
  role?: string;
  provider?: string;
  model?: string;
  threadId?: string;
  threadLink?: string;
  workspace?: string;
  brief?: string;
  state?: MemberState;
  channels?: string[];
  lastReadSeq?: number;
}

export interface UpdateMemberResponse {
  member: Member;
}

export interface CreatePostInput {
  agent: string;
  text: string;
  channel?: string;
  kind?: PostKind;
  screenshot?: PostScreenshot;
}

export interface CreatePostResult {
  post: Post;
  head: number;
  wakeTargets: WakeTarget[];
}

export type CreatePostResponse = CreatePostResult;

export interface ReadPostsOptions {
  since?: number;
  seqs?: number[];
  channel?: string;
  limit?: number;
  agent?: string;
}

export interface ReadPostsResult {
  posts: Post[];
  head: number;
}

export type ReadPostsResponse = ReadPostsResult;

export interface ManageChannelInput {
  op: ChannelOp;
  channel?: string;
  topic?: string;
  member?: string;
  creator?: string;
}

export interface ManageChannelResult {
  channels: Channel[];
  channel?: Channel;
}

export type ManageChannelResponse = ManageChannelResult;
