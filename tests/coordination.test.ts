import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PackHubClient } from "../src/client.js";
import { startHubServer, type HubServerHandle } from "../src/hub.js";
import { createPackMcpServer } from "../src/mcp.js";
import { PackStore } from "../src/store.js";
import { report } from "../src/coordination.js";

let hub: HubServerHandle, client: Client, id: string;
beforeEach(async () => {
  hub = await startHubServer({ port: 0, dataDir: mkdtempSync(join(tmpdir(), "pack-flow-")), writeHubFile: false });
  const server = createPackMcpServer(new PackHubClient(hub.url));
  client = new Client({name:"coordination-test",version:"1"});
  const [a,b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a),server.connect(b)]);
  id = hub.store.createSession({ title:"First" }).id;
  for (const name of ["author","review"]) hub.store.joinMember(id,{name, state:"waiting", threadId:name, model:"test", role:name});
  hub.store.createTask(id,{ id:"api",title:"API",assignees:["author"],reviewers:["review"],owns:["src/api.ts"] });
});
afterEach(async () => {
  await client.close();
  await hub.close();
  rmSync(hub.dataDir,{recursive:true,force:true});
});

async function call(name:string, args = {} as Record<string,unknown>, error = false) {
  const result = await client.callTool({name, arguments:{sessionId:id,...args}});
  const text = (result.content as Array<{text:string}>)[0].text;
  expect(Boolean(result.isError),text).toBe(error);
  return error ? text : JSON.parse(text);
}
const submit = { agent:"author", taskId:"api", text:"Patch", evidence:{
  revision:"v1", verdict:"submit", acceptanceCriteria:["Works"], results:[{command:"test",passed:true}],
}};
const approval = { ...submit, agent:"review", replyTo:1, evidence:{...submit.evidence,verdict:"approve"} };

it("keeps concurrent sessions separate and rejects missing or ambiguous IDs",async()=>{
  const second = hub.store.createSession().id;
  for (const sessionId of [undefined,"active"," ../bad"]) await call("pack_post",{sessionId,agent:"author",text:"bad"},true);
  await call("pack_post",{agent:"author",text:"first"});
  expect(hub.store.getSession(second).head).toBe(0);
  expect(hub.store.getSession(id).head).toBe(1);
  await call("pack_context",{sessionId:second,agent:"author"},true);
});

it("preserves notifications during lookups and posting, then briefs a replacement",async()=>{
  await call("pack_post",{agent:"review",text:"@author check this"});
  await call("pack_post",{agent:"review",kind:"decision",text:"agreed"});
  for (const filter of [{kind:"decision"},{channel:"main"},{limit:1},{seqs:[2]},{advanceRead:false}])
    await call("pack_read",{agent:"author",...filter});
  await call("pack_post",{agent:"author",text:"other work"});
  const read = () => call("pack_read",{agent:"author",unreadOnly:true});
  const first = await read();
  expect(first.posts[0].seq).toBe(1);
  expect(first.digest.protocol).toBeTruthy();
  expect((await read()).digest.protocol).toBeUndefined();
  expect((await call("pack_reconcile",{failedThreadIds:["author"]})).failed).toEqual(["author"]);
  await call("pack_status",{action:"set_state",name:"author",threadId:"replacement"});
  expect((await read()).digest.protocol).toBeTruthy();
});

it("names teammates and the owners of neighbouring cards in a brief",async()=>{
  const args = {agent:"author",taskId:"api",check:"npm test"};
  expect((await call("pack_dispatch",args)).brief).not.toContain("Teammates");
  hub.store.joinMember(id,{name:"fixer", state:"waiting"});
  hub.store.createTask(id,{ id:"fix",title:"Fix",assignees:["fixer"],blockedBy:["api"] });
  await call("pack_session",{action:"plan",threads:[{title:"API",goal:"Ship it",members:["author","review"]}]});
  const { brief } = await call("pack_dispatch",args);
  expect(brief).toContain("Teammates: review.");
  expect(brief).toContain("Your result goes to fixer.");
});

it("resumes a checkpoint from disk and enforces reported budgets and ownership",async()=>{
  const args = {agent:"author",taskId:"api",check:"npm test"};
  expect((await call("pack_dispatch",args)).brief).toContain(id);
  hub.store.joinMember(id,{name:"other",owns:["src"]});
  expect((await call("pack_dispatch",args)).ready).toBe(false);
  hub.store.updateMember(id,"other",{state:"done"});
  const checkpoint = {head:0,summary:"ready",next:"build",budgetUsd:1,concurrency:1};
  await call("pack_checkpoint",{checkpoint});
  expect(new PackStore(hub.dataDir).getSession(id).checkpoint).toEqual(checkpoint);
  hub.store.updateMember(id,"review",{state:"working"});
  expect((await call("pack_dispatch",args)).reasons).toContain("Concurrency limit reached");
  hub.store.updateMember(id,"review",{state:"waiting"});
  await call("pack_post",{agent:"author",text:"start",usage:{costUsd:1,tokens:50}});
  await call("pack_checkpoint",{checkpoint},true);
  expect((await call("pack_dispatch",args)).ready).toBe(false);
  expect((await call("pack_context",{agent:"author"})).checkpoint.next).toBe("build");
});

it("requires passing evidence and independent review of the latest revision",async()=>{
  await call("pack_session",{action:"close"},true);
  await call("pack_handoff",{...submit,evidence:{...submit.evidence,results:[{command:"test",passed:false}]}},true);
  expect((await call("pack_handoff",submit)).updatedTask.status).toBe("in_review");
  await call("pack_handoff",submit,true);
  await call("pack_handoff",{...approval,agent:"author"},true);
  await call("pack_handoff",{...approval,evidence:{...approval.evidence,revision:"old"}},true);
  await call("pack_task",{op:"update",taskId:"api",status:"done"},true);
  await call("pack_post",{agent:"author",taskId:"api",taskStatus:"done",text:"skip"},true);
  expect(hub.store.getSession(id).head).toBe(1);
  await call("pack_handoff",approval);
  expect((await call("pack_verify")).readyToClose).toBe(true);
  expect((await call("pack_verify",{revisions:[{taskId:"api",revision:"v2"}]})).readyToClose).toBe(false);
  await call("pack_session",{action:"close"},true);
  await call("pack_handoff",{...submit,evidence:{...submit.evidence,revision:"v2"}});
  await call("pack_handoff",approval,true);
  await call("pack_handoff",{...approval,replyTo:3,evidence:{...approval.evidence,revision:"v2"}});
  expect((await call("pack_session",{action:"close"})).session.status).toBe("closed");
  await call("pack_handoff",submit,true);
  await call("pack_verify",{revisions:[{taskId:"api",revision:"late"}]},true);
  expect((await call("pack_session",{action:"reopen"})).session.status).toBe("active");
});

it("reassesses repeated findings and invalidates changed requirements",async()=>{
  for (const replyTo of [1,3]) {
    await call("pack_handoff",submit);
    await call("pack_handoff",{...approval,replyTo,evidence:{...approval.evidence,verdict:"changes",blocking:["Fix"]}});
  }
  expect((await call("pack_reconcile")).warnings.join(" ")).toContain("reassessment");
  await call("pack_handoff",submit);
  await call("pack_handoff",{...approval,replyTo:5});
  hub.store.updateTask(id,"api",{description:"Add offline support"});
  expect(hub.store.getTask(id,"api").task).toMatchObject({status:"in_progress"});
  expect((await call("pack_verify")).readyToClose).toBe(false);
});

it("surfaces possible deadlocks, missing owners, stale activity and the longest dependency chain",async()=>{
  for(const [agent,target] of [["author","review"],["review","author"]])
    hub.store.createPost(id,{agent,text:"@"+target+" waiting",nextState:"waiting"});
  hub.store.batchCreateTasks(id,{items:[{id:"ui",title:"UI",blockedBy:["api"]},{id:"qa",title:"QA",blockedBy:["api","ui"]}]});
  hub.store.joinMember(id,{name:"idle"});
  const state=report(hub.store.getSession(id),Date.now()+960000);
  expect(state.warnings.join(" ")).toMatch(/waiting on each other/);
  expect(state.warnings.join(" ")).toMatch(/needs an active author/);
  expect(state.warnings.join(" ")).toMatch(/no board activity/);
  expect(state.criticalPath).toEqual(["api","ui","qa"]);
  expect(state.outstanding.length).toBe(2);
});

it("rejects invalid evidence, unexpected fields and non-local access",async()=>{
  const url=hub.url+"/api/sessions/"+id;
  for (const body of [{...submit,evidence:{...submit.evidence,admin:true}},{...submit,usage:{costUsd:-1}}]) {
    const response=await fetch(url+"/posts",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    expect(response.status).toBe(400);
  }
  expect((await fetch(url+"/report",{headers:{origin:"https://example.com"}})).status).toBe(403);
  expect((await fetch(hub.url+"/api/sessions/unknown/report")).status).toBe(404);
  expect((await (await fetch(url+"/report")).json()).head).toBe(0);
});

it("keeps gaps and trailing excluded blockers unread, including empty pages", async () => {
  for (const text of ["first", "@author [blocked] check", "last"])
    await call("pack_post", {agent:"review", text});
  const read = (args = {}) => call("pack_read", {agent:"author", ...args});
  expect((await read({since:2})).posts.map(p => p.seq)).toEqual([3]);
  await read({since:3, limit:1});
  expect((await read({unreadOnly:true, limit:1})).posts[0].seq).toBe(1);
  await call("pack_post", {agent:"review", text:"@author [blocked] still waiting"});
  const filter = {excludeKinds:["blocker"], advanceRead:true, unreadOnly:true};
  expect((await read(filter)).posts.map(p => p.seq)).toEqual([3]);
  expect((await read({...filter, limit:5})).posts).toEqual([]);
  expect((await read({unreadOnly:true})).posts.map(p => p.seq)).toEqual([4]);
});

it("invalidates transitive downstream approvals after an upstream revision changes", async () => {
  hub.store.batchCreateTasks(id,{items:[
    {id:"ui", title:"UI", assignees:["author"], blockedBy:["api"]},
    {id:"qa", title:"QA", assignees:["author"], blockedBy:["ui"]},
  ]});
  await call("pack_handoff",submit);
  await call("pack_handoff",approval);
  for (const taskId of ["ui","qa"])
    await call("pack_handoff",{...submit, taskId, evidence:{...submit.evidence,verdict:"complete"}});
  expect((await call("pack_verify")).readyToClose).toBe(true);
  await call("pack_verify",{revisions:[{taskId:"api",revision:"v2"}]});
  await call("pack_handoff",{...submit,evidence:{...submit.evidence,revision:"v2"}});
  await call("pack_handoff",{...approval,replyTo:5,evidence:{...approval.evidence,revision:"v2"}});
  for (const taskId of ["ui","qa"]) {
    const {task} = hub.store.getTask(id,taskId);
    expect(task.status).toBe("todo");
    expect(task.verified).toBeUndefined();
  }
  await call("pack_session",{action:"close"},true);
});

it("blocks dispatch and evidence against an unverified legacy dependency", async () => {
  hub.store.createTask(id,{id:"ui", title:"UI", assignees:["author"], blockedBy:["api"]});
  await call("pack_task",{op:"update",taskId:"api",status:"done"});
  await call("pack_dispatch",{agent:"author",taskId:"ui",check:"test"},true);
  await call("pack_handoff",{...submit,taskId:"ui",evidence:{...submit.evidence,verdict:"complete"}},true);
  hub.store.updateTask(id,"api",{reviewers:[]});
  expect(hub.store.getTask(id,"api").task.status).not.toBe("done");
});

it("excludes alpha from concurrency and checks both sources of ownership once", async () => {
  hub.store.joinMember(id,{name:"alpha"});
  hub.store.createTask(id,{id:"lead",title:"Integrate",assignees:["alpha"]});
  hub.store.updateMember(id,"review",{state:"working"});
  await call("pack_checkpoint",{checkpoint:{summary:"working",next:"check",head:0,concurrency:1}});
  expect((await call("pack_dispatch",{agent:"alpha",taskId:"lead",check:"test"})).ready).toBe(true);
  hub.store.updateMember(id,"author",{owns:["src/shared.ts","src/api.ts"]});
  hub.store.joinMember(id,{name:"other",owns:["src"]});
  const result = await call("pack_dispatch",{agent:"author",taskId:"api",check:"test"});
  expect(result.conflicts.map(c => c.path).sort()).toEqual(["src/api.ts","src/shared.ts"]);
});

it("keeps the lead wake while routing a fresh reviewer", async () => {
  hub.store.joinMember(id,{name:"lead",state:"waiting",threadId:"lead-thread"});
  const result = await call("pack_handoff",{...submit,text:"@lead @review ready"});
  expect(result.wakeup_hint).toContain('threadId: "lead-thread"');
  expect(result.wakeup_hint).not.toContain('threadId: "review"');
});

it("stops dispatch at a decimal budget and locks closed plan and title", async () => {
  await call("pack_checkpoint",{checkpoint:{summary:"start",next:"check",head:0,budgetUsd:0.1}});
  for (const costUsd of [0.03,0.06,0.01]) await call("pack_post",{agent:"author",text:"cost",usage:{costUsd}});
  expect((await call("pack_reconcile")).budgetReached).toBe(true);
  expect((await call("pack_dispatch",{agent:"author",taskId:"api",check:"test"})).ready).toBe(false);
  const sessionId = hub.store.createSession().id;
  await call("pack_session",{sessionId,action:"close"});
  await call("pack_session",{sessionId,action:"title",title:"late"},true);
  await call("pack_session",{sessionId,action:"plan",goalTitle:"late"},true);
});
