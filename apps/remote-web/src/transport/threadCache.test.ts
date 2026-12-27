//! Bound inactive chat history without invalidating the newest snapshot.
import {expect,it} from "vitest";
import {threadCache} from "./threadCache";
it("evicts least recently viewed chats by total rows and keeps the latest oversized chat",()=>{
 const cache=threadCache<{rows:number[]}>(3,4);
 const pair={rows:[1,2]};
 cache.set("a",pair);
 cache.set("b",pair);
 cache.get("a");
 cache.set("c",pair);
 expect(cache.get("b")).toBeUndefined();
 expect(cache.get("a")).toBe(pair);
 cache.set("d",{rows:[1,2,3,4,5]});
 expect(cache.get("a")).toBeUndefined();
 expect(cache.get("d")?.rows.length).toBe(5);
 cache.clear();
 expect(cache.get("d")).toBeUndefined();
});
