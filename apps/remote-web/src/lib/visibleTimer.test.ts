//! A hidden chat must not wake once per second or lose elapsed time.
import {it,expect,vi} from "vitest";
import {visibleTimer} from "./visibleTimer";

it("suspends ticks while hidden, catches up on return and cleans up",()=>{
  vi.useFakeTimers();
  try {
    const page=Object.assign(new EventTarget(),{hidden:false});
    const tick=vi.fn();
    const stop=visibleTimer(page,tick);
    vi.advanceTimersByTime(1000);
    page.hidden=true;
    page.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(4000);
    expect(tick).toHaveBeenCalledTimes(1);
    page.hidden=false;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(tick).toHaveBeenLastCalledWith(5);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  } finally {vi.useRealTimers();}
});
