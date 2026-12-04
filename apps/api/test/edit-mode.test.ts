import { runDurableObjectAlarm } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { describe, expect, it } from "vitest";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import type { Env } from "../src/env";
import {
  BASE,
  call,
  comment,
  createArtifact,
  createToken,
  createWorkspace,
  json,
  readArtifact,
  signup,
} from "./helpers";

const DOC = "# Spec\n\n## 3. Data\nAll images are stored in R2.\n";

async function setup() {
  const owner = await signup("Hoang");
  const ws = await createWorkspace(owner);
  const { secret } = await createToken(owner, ws.slug);
  const artifact = await createArtifact(secret, ws.slug, "Spec", DOC);
  const editMode = (mode: string) =>
    call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/edit-mode`, {
      method: "POST",
      auth: owner.cookie,
      body: JSON.stringify({ mode }),
    });
  return { owner, ws, agent: secret, artifact, editMode };
}

/** Minimal y-websocket style client over a Workers WebSocket. */
async function connectEditor(path: string, cookie: string) {
  const res = await exports.default.fetch(`${BASE}${path}?mode=yjs`, { headers: { Upgrade: "websocket", cookie } });
  expect(res.status).toBe(101);
  const socket = res.webSocket;
  if (!socket) throw new Error("no websocket");
  const doc = new Y.Doc();
  socket.accept();
  let queue = Promise.resolve();
  const receive = (bytes: Uint8Array) => {
    const decoder = decoding.createDecoder(bytes);
    if (decoding.readVarUint(decoder) !== 0) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.readSyncMessage(decoder, encoder, doc, "server");
    if (encoding.length(encoder) > 1) socket.send(encoding.toUint8Array(encoder));
  };
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") return;
    // Client-side Workers sockets deliver binary frames as Blob; keep frame order.
    const data = event.data as Blob | ArrayBuffer;
    queue = queue.then(async () => receive(new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data)));
  });
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === "server") return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeUpdate(encoder, update);
    socket.send(encoding.toUint8Array(encoder));
  });
  const text = doc.getText("markdown");
  const until = async (predicate: () => boolean) => {
    for (let i = 0; i < 200 && !predicate(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(predicate()).toBe(true);
  };
  return { socket, doc, text, until };
}

describe("opt-in Yjs edit mode", () => {
  it("syncs editors, merges agent patches, keeps readers on the old seq and flushes once", async () => {
    const { owner, ws, agent, artifact, editMode } = await setup();
    const { thread } = await json<{ thread: { id: string } }>(
      await comment(owner.cookie, ws.slug, artifact.id, { quoteExact: "stored in R2", bodyMarkdown: "Which bucket?" }),
    );
    expect(await json(await editMode("live_yjs"))).toEqual({ headSeq: 1, editMode: "live_yjs" });

    const editor = await connectEditor(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/ws`, owner.cookie);
    await editor.until(() => editor.text.toString() === DOC);

    // Human types before the commented passage; the anchor must follow the text.
    editor.text.insert(DOC.indexOf("All images"), "Note: ");
    const patched = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, {
      method: "PATCH",
      auth: agent,
      body: JSON.stringify({ baseSeq: 1, operations: [{ op: "append", content: "## 4. Loop" }] }),
    });
    expect(await json(patched)).toMatchObject({ success: true, headSeq: 1, mergedIntoEditSession: true });
    await editor.until(() => editor.text.toString().includes("## 4. Loop"));

    const reader = await readArtifact(owner.cookie, ws.slug, artifact.id);
    expect(reader.artifact.headSeq).toBe(1);
    expect(reader.contentMarkdown).toBe(DOC);

    expect(await json(await editMode("readonly_comment"))).toEqual({ headSeq: 2, editMode: "readonly_comment" });
    const after = await readArtifact(owner.cookie, ws.slug, artifact.id);
    expect(after.contentMarkdown).toBe("# Spec\n\n## 3. Data\nNote: All images are stored in R2.\n\n## 4. Loop\n");
    const moved = after.comments.find((c) => c.id === thread.id);
    expect(moved).toMatchObject({ status: "open", anchorSeq: 2 });
    expect(after.contentMarkdown.slice(moved?.startOffsetUtf16 ?? -1, moved?.endOffsetUtf16 ?? -1)).toBe(
      "stored in R2",
    );
  });

  it("flushes on the idle alarm after the last editor disconnects", async () => {
    const { owner, ws, artifact, editMode } = await setup();
    await editMode("live_yjs");
    const editor = await connectEditor(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/ws`, owner.cookie);
    await editor.until(() => editor.text.length > 0);
    editor.text.insert(editor.text.length, "Edited by hand.\n");
    await new Promise((r) => setTimeout(r, 50));
    editor.socket.close();
    await new Promise((r) => setTimeout(r, 50));

    const coordinator = (env as unknown as Env).ARTIFACT_COORDINATOR.getByName(artifact.id);
    expect(await runDurableObjectAlarm(coordinator)).toBe(true);
    const after = await readArtifact(owner.cookie, ws.slug, artifact.id);
    expect(after.artifact).toMatchObject({ headSeq: 2 });
    expect(after.contentMarkdown.endsWith("Edited by hand.\n")).toBe(true);
  });

  it("returns 409 when a stale agent patch overlaps text a human changed in the session", async () => {
    const { owner, ws, agent, artifact, editMode } = await setup();
    await editMode("live_yjs");
    const editor = await connectEditor(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/ws`, owner.cookie);
    await editor.until(() => editor.text.toString() === DOC);
    editor.text.insert(DOC.indexOf("R2."), "Cloudflare ");
    await new Promise((r) => setTimeout(r, 50));
    const res = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, {
      method: "PATCH",
      auth: agent,
      body: JSON.stringify({
        baseSeq: 1,
        operations: [{ op: "replace_text", search: "stored in", content: "kept in" }],
      }),
    });
    expect(res.status).toBe(409);
    editor.socket.close();
  });

  it("refuses Yjs sockets for agents and when no session is live", async () => {
    const { owner, ws, agent, artifact } = await setup();
    const path = `${BASE}/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/ws?mode=yjs`;
    const notLive = await exports.default.fetch(path, { headers: { Upgrade: "websocket", cookie: owner.cookie } });
    expect(notLive.status).toBe(409);
    const asAgent = await exports.default.fetch(path, {
      headers: { Upgrade: "websocket", authorization: `Bearer ${agent}` },
    });
    expect(asAgent.status).toBe(403);
  });

  it("tracks active editors and broadcasts session_joined, session_agent_merged and session_left", async () => {
    const { owner, ws, agent, artifact, editMode } = await setup();
    const linh = await signup("Linh");
    const linhEmail = (await json<{ user: { email: string } }>(await call("/v1/me", { auth: linh.cookie }))).user.email;
    await call(`/v1/workspaces/${ws.slug}/members`, {
      method: "POST",
      auth: owner.cookie,
      body: JSON.stringify({ email: linhEmail, role: "editor" }),
    });

    const pushRes = await exports.default.fetch(`${BASE}/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/ws`, {
      headers: { Upgrade: "websocket", cookie: owner.cookie },
    });
    expect(pushRes.status).toBe(101);
    const push = pushRes.webSocket;
    if (!push) throw new Error("no websocket");
    const events: { type: string; payload: Record<string, unknown> }[] = [];
    push.accept();
    push.addEventListener("message", (event) => {
      if (typeof event.data === "string") events.push(JSON.parse(event.data));
    });
    const waitFor = async (type: string, count = 1) => {
      for (let i = 0; i < 200 && events.filter((e) => e.type === type).length < count; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(events.filter((e) => e.type === type).length).toBeGreaterThanOrEqual(count);
    };

    expect(await json(await editMode("live_yjs"))).toEqual({ headSeq: 1, editMode: "live_yjs" });
    await waitFor("session_joined");
    const detail = await readArtifact(owner.cookie, ws.slug, artifact.id);
    expect(detail.artifact).toMatchObject({ editMode: "live_yjs", activeEditors: ["Hoang"] });

    const editor = await connectEditor(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/ws`, owner.cookie);
    await editor.until(() => editor.text.toString() === DOC);

    const joined = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/edit-mode`, {
      method: "POST",
      auth: linh.cookie,
      body: JSON.stringify({ mode: "live_yjs" }),
    });
    expect(joined.status).toBe(200);
    await waitFor("session_joined", 2);
    const twoEditors = await readArtifact(owner.cookie, ws.slug, artifact.id);
    expect(twoEditors.artifact.activeEditors).toEqual(expect.arrayContaining(["Hoang", "Linh"]));

    const patched = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, {
      method: "PATCH",
      auth: agent,
      body: JSON.stringify({
        baseSeq: 1,
        operations: [{ op: "replace_section", headingPath: ["## 3. Data"], content: "All images live in R2.\n" }],
      }),
    });
    expect(await json(patched)).toMatchObject({ mergedIntoEditSession: true });
    await waitFor("session_agent_merged");
    const merged = events.find((e) => e.type === "session_agent_merged");
    expect(merged?.payload).toMatchObject({ heading: "## 3. Data", fromSeq: 1 });
    expect(Number(merged?.payload.added)).toBeGreaterThan(0);

    editor.socket.close();
    await waitFor("session_left");
    expect(events.find((e) => e.type === "session_left")?.payload).toMatchObject({ actorName: "Hoang" });

    expect(await json(await editMode("readonly_comment"))).toMatchObject({
      editMode: "readonly_comment",
      headSeq: 2,
    });
    const kinds = await (env as unknown as Env).DB.prepare(
      "SELECT kind FROM activity_events WHERE artifact_id = ? ORDER BY created_at ASC, id ASC",
    )
      .bind(artifact.id)
      .all<{ kind: string }>();
    expect(kinds.results.map((row) => row.kind)).toEqual(
      expect.arrayContaining([
        "edit_session_started",
        "edit_session_joined",
        "edit_session_left",
        "edit_session_flushed",
      ]),
    );
    push.close();
  });
});
