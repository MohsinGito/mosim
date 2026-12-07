import { useApp } from "@/stores/app";
import { SectionPage } from "./SectionPage";

/** Live ops (doc 09): the game's own panels, from view specs and its liveops adapter. */
export default function LiveOpsArea() {
  const path = useApp((s) => s.route.path);
  const navigate = useApp((s) => s.navigate);
  return <SectionPage sectionId="liveops" path={path} go={(p) => navigate("liveops", p)} configs />;
}
