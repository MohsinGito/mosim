import { Shell } from "@/app/Shell";
import { TooltipProvider } from "@/kit";

export function App() {
  return (
    <TooltipProvider>
      <Shell />
    </TooltipProvider>
  );
}
