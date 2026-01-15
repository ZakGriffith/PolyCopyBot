"use client";

import { PerformanceComparison } from "../_components/PerformanceComparison";
import { ExecutionInsights } from "../_components/ExecutionInsights";

export default function PerformancePage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 p-6">
      <div className="max-w-7xl mx-auto">
        <div className="mb-6">
          <h1 className="text-3xl font-bold text-white">Whale vs Us Performance</h1>
          <p className="text-slate-400 mt-2">
            Compare whale trading performance against our copy executions. Identify missed opportunities and areas for improvement.
          </p>
        </div>
        
        <PerformanceComparison />
        <ExecutionInsights />
      </div>
    </div>
  );
}
