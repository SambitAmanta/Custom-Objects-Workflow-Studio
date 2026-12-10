import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface MarkdownMessageProps {
  content: string;
}

export const MarkdownMessage: React.FC<MarkdownMessageProps> = ({ content }) => {
  return (
    <div className="text-sm leading-relaxed text-slate-800 dark:text-slate-100">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p className="mb-2.5 last:mb-0">{children}</p>,
          strong: ({ children }) => (
            <strong className="font-semibold text-slate-950 dark:text-white">{children}</strong>
          ),
          em: ({ children }) => (
            <em className="italic text-slate-700 dark:text-slate-200">{children}</em>
          ),
          h1: ({ children }) => (
            <h3 className="mt-3 mb-1.5 text-sm font-bold text-slate-950 first:mt-0 dark:text-white">
              {children}
            </h3>
          ),
          h2: ({ children }) => (
            <h4 className="mt-3 mb-1.5 text-sm font-bold text-slate-900 first:mt-0 dark:text-white">
              {children}
            </h4>
          ),
          h3: ({ children }) => (
            <h5 className="mt-2.5 mb-1 text-xs font-bold uppercase tracking-wide text-indigo-600 first:mt-0 dark:text-indigo-300">
              {children}
            </h5>
          ),
          ul: ({ children }) => (
            <ul className="mb-2.5 ml-4 list-disc space-y-1 last:mb-0 marker:text-indigo-500 dark:marker:text-indigo-400">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="mb-2.5 ml-4 list-decimal space-y-1 last:mb-0 marker:font-semibold marker:text-indigo-600 dark:marker:text-indigo-400">
              {children}
            </ol>
          ),
          li: ({ children }) => <li className="pl-0.5">{children}</li>,
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-indigo-600 underline underline-offset-2 hover:text-indigo-500 dark:text-indigo-400 dark:hover:text-indigo-300"
            >
              {children}
            </a>
          ),
          blockquote: ({ children }) => (
            <blockquote className="my-2.5 border-l-2 border-indigo-400 pl-3 text-slate-600 italic dark:border-indigo-500/70 dark:text-slate-300">
              {children}
            </blockquote>
          ),
          code: ({ className, children, ...props }) => {
            const isBlock = Boolean(className?.includes("language-"));
            if (!isBlock) {
              return (
                <code
                  className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[12px] text-indigo-700 dark:bg-slate-800 dark:text-indigo-200"
                  {...props}
                >
                  {children}
                </code>
              );
            }
            return (
              <pre className="my-2.5 overflow-x-auto rounded-lg border border-slate-200 bg-slate-900 p-3 font-mono text-xs text-slate-100 dark:border-slate-700/80 dark:bg-slate-950">
                <code className={className} {...props}>
                  {children}
                </code>
              </pre>
            );
          },
          table: ({ children }) => (
            <div className="my-2.5 overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs dark:divide-slate-700">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-slate-100 text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:bg-slate-800/80 dark:text-slate-300">
              {children}
            </thead>
          ),
          th: ({ children }) => <th className="px-2.5 py-1.5">{children}</th>,
          td: ({ children }) => (
            <td className="border-t border-slate-200 px-2.5 py-1.5 text-slate-700 dark:border-slate-800 dark:text-slate-200">
              {children}
            </td>
          ),
          hr: () => <hr className="my-3 border-slate-200 dark:border-slate-700/80" />,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};
