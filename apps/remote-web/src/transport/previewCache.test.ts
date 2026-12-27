//! Verifies thumbnail reuse within a connection and bounded retention.
import {expect,it,vi} from "vitest";
import {previewCache} from "./previewCache";
it("shares in-flight thumbnails, evicts old bytes and retries failures",async()=>{
 const load=vi.fn(async(id:string)=>new Blob([id]));
 const read=previewCache(load,3);
 const [a,b]=await Promise.all([read("aa"),read("aa")]);
 expect(a).toBe(b);
 expect(await read("aa")).toBe(a);
 await read("bb");
 expect(await read("aa")).not.toBe(a);
 expect(load).toHaveBeenCalledTimes(3);
 load.mockRejectedValueOnce(new Error("offline"));
 await expect(read("x")).rejects.toThrow();
 expect((await read("x")).size).toBe(1);
});
