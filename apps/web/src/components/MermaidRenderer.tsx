import React, { useEffect, useId, useState } from "react";
import mermaid from "mermaid";

interface MermaidRendererProps {
  chart: string;
  isDark?: boolean;
}

export const MermaidRenderer: React.FC<MermaidRendererProps> = ({ chart, isDark = false }) => {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [svgContent, setSvgContent] = useState<string>("");
  const [renderError, setRenderError] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;

    const renderDiagram = async () => {
      if (!chart || !chart.trim()) {
        if (isMounted) setSvgContent("");
        return;
      }

      try {
        mermaid.initialize({
          startOnLoad: false,
          theme: "base",
          themeVariables: isDark
            ? {
                background: "#0f172a",
                primaryColor: "#1e293b",
                primaryTextColor: "#f1f5f9",
                primaryBorderColor: "#6366f1",
                lineColor: "#818cf8",
                secondaryColor: "#1e1b4b",
                tertiaryColor: "#0f172a",
                edgeLabelBackground: "#1e293b",
                fontFamily: "Inter, system-ui, sans-serif",
              }
            : {
                background: "#ffffff",
                primaryColor: "#eef2ff",
                primaryTextColor: "#0f172a",
                primaryBorderColor: "#6366f1",
                lineColor: "#6366f1",
                secondaryColor: "#f8fafc",
                tertiaryColor: "#f1f5f9",
                edgeLabelBackground: "#ffffff",
                fontFamily: "Inter, system-ui, sans-serif",
              },
          flowchart: {
            curve: "basis",
            padding: 16,
            useMaxWidth: true,
          },
          securityLevel: "strict",
        });

        const uniqueId = `schemaloom-mmd-${reactId}-${Date.now()}`;
        const { svg } = await mermaid.render(uniqueId, chart);
        if (isMounted) {
          setSvgContent(svg);
          setRenderError(null);
        }
      } catch (err: any) {
        if (isMounted) {
          setRenderError(err?.message || "Could not render workflow diagram");
        }
      }
    };

    void renderDiagram();

    return () => {
      isMounted = false;
    };
  }, [chart, isDark, reactId]);

  if (renderError) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
        Unable to draw flow diagram: {renderError}
      </div>
    );
  }

  return (
    <div className="flex min-h-[240px] w-full items-center justify-center overflow-x-auto rounded-xl border border-slate-200 bg-slate-50/60 p-5 dark:border-slate-800 dark:bg-slate-950/70">
      {svgContent ? (
        <div
          className="w-full max-w-2xl [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
          dangerouslySetInnerHTML={{ __html: svgContent }}
        />
      ) : (
        <span className="text-xs text-slate-400 dark:text-slate-500">Generating diagram...</span>
      )}
    </div>
  );
};
