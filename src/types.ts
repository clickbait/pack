export type MemberState = "working" | "waiting" | "done" | "dismissed";
export type SessionStatus = "active" | "closed";
export type PostKind = "brief" | "message" | "done" | "blocker" | "stall" | "user" | "decision" | "review";
export type PostPriority = "normal" | "high" | "urgent";
export type ChannelOp = "create" | "list" | "subscribe" | "unsubscribe" | "archive";
export type HubEventType = "snapshot" | "session_updated" | "member_updated" | "post_created" | "channel_updated";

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
  state: MemberState;
  channels: string[];
  joinedAt: string;
  updatedAt: string;
  lastPostSeq: number;
  lastPostTime?: string;
  lastReadSeq: number;
}

export interface PostScreenshot { path: string; caption: string; }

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
  replyTo?: number;
  files?: string[];
  checks?: string[];
  contracts?: string[];
  priority?: PostPriority;
}

export interface CompactPost {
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
  mentions?: string[];
  channelMentions?: string[];
  broadcast?: boolean;
  screenshot?: PostScreenshot;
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
}

export interface DecisionSummary {
  seq: number;
  agent: string;
  channel: string;
  text: string;
  time: string;
  contracts?: string[];
}

export interface ReadDigest {
  head: number;
  unreadCount: number;
  activeBlockers: ActiveBlocker[];
  pendingMentions: number[];
  memberStates: Record<string, MemberState>;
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
}
export interface HubInfo { pid: number; port: number; url: string; startedAt: string; }
export interface HubEvent<T = unknown> { type: HubEventType; sessionId?: string; timestamp: string; data: T; }
export interface HealthResponse { ok: true; pid: number; port: number; version: string; }
export interface ListSessionsResponse { sessions: SessionSummary[]; activeSessionId: string | null; }
export interface SessionResponse { session: Session; boardUrl: string; }

export interface CreateSessionInput extends Partial<Omit<SessionPlan, "updatedAt">> {
  id?: string;
  title?: string;
  plan?: SessionPlan;
  setActive?: boolean;
}
export type UpdateSessionInput = Omit<CreateSessionInput, "id"> & { status?: SessionStatus };
export type UpdateMemberInput = Partial<
  Pick<Member, "role" | "provider" | "model" | "threadId" | "threadLink" | "workspace" | "brief" | "owns" | "state" | "channels" | "lastReadSeq">
>;
export type JoinMemberInput = Omit<UpdateMemberInput, "lastReadSeq"> & { name: string; postedBy?: string };
export interface JoinMemberResult {
  member: Member;
  briefPost?: Post;
  head: number;
  boardUrl?: string;
  ownershipConflicts?: OwnershipConflict[];
}
export interface CreatePostInput {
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
}
export interface CreatePostResult {
  post: Post;
  head: number;
  wakeTargets: WakeTarget[];
  memberState?: MemberState;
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
  compact?: boolean;
  advanceRead?: boolean;
}
export interface ReadPostsResult { posts: Post[]; head: number; }
export interface ManageChannelInput { op: ChannelOp; channel?: string; topic?: string; member?: string; creator?: string; }
export interface ManageChannelResult { channels: Channel[]; channel?: Channel; }
