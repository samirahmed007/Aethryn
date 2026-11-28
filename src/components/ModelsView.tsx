"use client";
import { Boxes } from "lucide-react";
import { useApp } from "./AppData";
import { ModelTable } from "./ModelTable";
import { PageHeader } from "./ui";

export function ModelsView() {
  const { models, providers } = useApp();
  const ready = models.filter((m) => m.enabled && providers.find((p) => p.id === m.providerId)?.enabled).length;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl p-4 md:p-7">
        <PageHeader icon={<Boxes size={20} />} title="All models" subtitle={`${models.length} models across ${providers.length} providers · ${ready} routable`} />
        <div className="card p-4 md:p-5">
          <ModelTable rows={models} showProvider />
        </div>
      </div>
    </div>
  );
}
