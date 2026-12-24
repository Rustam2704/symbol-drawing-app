import assert from "node:assert/strict";
import test from "node:test";

import { createAsyncTaskQueue } from "../modules/async-task-queue.js";

test("async queue limits concurrency and drains in order", async () => {
  const queue = createAsyncTaskQueue({ concurrency: 2 });
  const releases = [];
  let running = 0;
  let maxRunning = 0;
  const tasks = [1, 2, 3].map((value) => queue.run(() => new Promise((resolve) => {
    running += 1;
    maxRunning = Math.max(maxRunning, running);
    releases.push(() => {
      running -= 1;
      resolve(value);
    });
  })));
  await Promise.resolve();
  assert.equal(queue.activeCount, 2);
  assert.equal(queue.pendingCount, 1);
  releases.shift()();
  await new Promise((resolve) => setTimeout(resolve, 0));
  releases.splice(0).forEach((release) => release());
  assert.deepEqual(await Promise.all(tasks), [1, 2, 3]);
  assert.equal(maxRunning, 2);
});

test("async queue rejects pending work when cleared", async () => {
  const queue = createAsyncTaskQueue({ concurrency: 1 });
  let release;
  const active = queue.run(() => new Promise((resolve) => { release = resolve; }));
  const pending = queue.run(() => 2);
  await Promise.resolve();
  queue.clear();
  await assert.rejects(pending, { name: "AbortError" });
  release(1);
  assert.equal(await active, 1);
});

test("clearing the queue tells running tasks to give up and frees their places", async () => {
  const queue = createAsyncTaskQueue({ concurrency: 1 });
  const running = queue.run((signal) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("given up")));
  }));
  await Promise.resolve();
  queue.clear();
  const next = queue.run((signal) => signal.aborted);
  await assert.rejects(running, /given up/);
  assert.equal(await next, false);
});

test("a task that was cleared before it began does not begin", async () => {
  const queue = createAsyncTaskQueue();
  let hasBegun = false;
  const task = queue.run(() => { hasBegun = true; });
  queue.clear();
  await assert.rejects(task, { name: "AbortError" });
  assert.equal(hasBegun, false);
});

test("a cleared task that still runs keeps its place until it is over", async () => {
  const queue = createAsyncTaskQueue({ concurrency: 1 });
  let release;
  const first = queue.run(() => new Promise((resolve) => { release = resolve; }));
  await Promise.resolve();
  queue.clear();
  let hasBegun = false;
  const next = queue.run(() => { hasBegun = true; });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(hasBegun, false);
  release();
  await Promise.all([first, next]);
  assert.equal(hasBegun, true);
  assert.equal(queue.activeCount, 0);
});

test("clearing the queue drops every waiting task", async () => {
  const queue = createAsyncTaskQueue({ concurrency: 1 });
  let release;
  const active = queue.run(() => new Promise((resolve) => { release = resolve; }));
  const begun = [];
  const waiting = [1, 2, 3].map((value) => queue.run(() => begun.push(value)));
  const outcomes = Promise.allSettled(waiting);
  await Promise.resolve();
  queue.clear();
  release();
  await active;
  assert.deepEqual((await outcomes).map(({ status }) => status), ["rejected", "rejected", "rejected"]);
  assert.deepEqual(begun, []);
});
