import { describe, expect, it } from "vitest";
import { motion } from "./motion";
import { actions, fps, type Scene } from "./script";

describe("主播动作", () => {
  it("看稿时两只手握住稿纸，读完一行后抬头", () => {
    const read = (time: number) => motion("read", time, time, 6);
    expect(read(1).head.pitch).toBeGreaterThan(read(2.5).head.pitch);
    for (let frame = 5; frame < 66; frame++) {
      const pose = read(frame / fps);
      expect(pose.notes?.open).toBe(1);
      expect(pose.left.x).toBeCloseTo(-pose.right.x);
      expect(pose.left.y).toBeCloseTo(pose.notes!.height);
      expect(pose.right.y).toBeCloseTo(pose.notes!.height);
      expect(pose.left.z).toBeCloseTo(pose.right.z);
    }
  });

  it("短镜头也能完成动作，镜头边界恢复自然站姿", () => {
    for (const action of Object.keys(actions) as Scene["action"][]) {
      for (const seconds of [1, 4]) {
        const last = (seconds * fps - 1) / fps;
        for (const time of [0, last]) {
          const pose = motion(action, time, time, seconds);
          expect(pose.notes).toBeUndefined();
          expect(pose.jump).toBe(0);
          expect(pose.left.x).toBeCloseTo(
            motion("idle", time, time, seconds).left.x,
          );
        }
      }
    }
    expect(motion("cheer", 0.25, 0.25, 1).jump).toBeGreaterThan(3);
    expect(motion("look", 0.5, 0.5, 1).head.yaw).toBeGreaterThan(1);
    expect(motion("bow", 0.5, 0.5, 1).body.pitch).toBeGreaterThan(0.5);
  });
});
