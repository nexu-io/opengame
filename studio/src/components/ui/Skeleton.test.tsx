// @vitest-environment happy-dom

import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupMounted, mountHost } from "./mountHost.testHelpers";
import { Skeleton } from "./Skeleton";

afterEach(cleanupMounted);

describe("Skeleton", () => {
  it("renders open-design-ui SkeletonBlock with aria-hidden and animation enabled by default", () => {
    const host = mountHost(<Skeleton className="h-10 w-16" style={{ opacity: 0.8 }} />);
    const block = host.querySelector<HTMLElement>('[data-odui-component="skeleton"][data-slot="skeleton-block"]');

    expect(block).not.toBeNull();
    expect(block?.getAttribute("aria-hidden")).toBe("true");
    expect(block?.getAttribute("data-animation")).toBe("true");
    expect(block?.getAttribute("data-animated")).toBe("true");
    expect(block?.className).toContain("h-10");
    expect(block?.className).toContain("w-16");
    expect(block?.className).toContain("rounded-md");
    expect(block?.style.opacity).toBe("0.8");
  });

  it("omits animation attributes when animated is false and lets consumer radius override default", () => {
    const host = mountHost(<Skeleton animated={false} className="rounded-full" />);
    const block = host.querySelector<HTMLElement>('[data-odui-component="skeleton"][data-slot="skeleton-block"]');

    expect(block).not.toBeNull();
    expect(block?.getAttribute("aria-hidden")).toBe("true");
    expect(block?.getAttribute("data-animation")).toBeNull();
    expect(block?.getAttribute("data-animated")).toBeNull();
    expect(block?.className).toContain("rounded-full");
    expect(block?.className).not.toContain("rounded-md");
  });
});
