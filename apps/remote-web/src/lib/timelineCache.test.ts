//! A streaming update must leave settled message groups intact.
import { expect, test } from "vitest";
import { timelineCache } from "./timelineCache";
import { groupTimelineRows } from "./protocol";
test("streaming a later turn reuses earlier groups and replaces pending steps",()=>{
 const group=timelineCache();
 const rows=["human","assistant","human","tool"].map((kind,i)=>({kind,key:String(i)}));
 const first=group(rows);
 const next=group([...rows,{kind:"tool",key:"4"}]);
 expect(next[0]).toBe(first[0]);
 expect(next[1]).toBe(first[1]);
 expect(next[3].rows).toHaveLength(2);
 expect(first[3].rows).toHaveLength(1);
 expect(group(rows.slice(0,1))).toEqual(groupTimelineRows(rows.slice(0,1)));
});
