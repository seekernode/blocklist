import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { AssistantView } from "./assistant-view";
import { BreaksView } from "./breaks-view";
import { HistoryView } from "./history-view";
import { ListView } from "./list-view";
import { RootView } from "./root-view";
import { TodayView } from "./today-view";
import { QueryClient } from "@tanstack/react-query";
import { ErrorBoundaryView } from "@/ui/components";

const rootRoute = createRootRouteWithContext<{
  queryClient: QueryClient;
}>()({
  component: RootView,
  errorComponent: ErrorBoundaryView,
  notFoundComponent: () => {
    return (
      <div className="flex flex-col items-center justify-center h-screen">
        <div className="drag-region fixed top-0 left-0 right-0 h-13" />
        <p className="text-secondary">Route not found</p>
      </div>
    );
  },
});

const todayRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: TodayView,
  staticData: {
    title: "Today",
  },
});

const listRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/list/$listId",
  component: ListView,
  staticData: {
    title: "Block List",
  },
});

const historyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/history",
  component: HistoryView,
  staticData: {
    title: "History",
  },
});

const assistantRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/assistant",
  component: AssistantView,
  staticData: {
    title: "Assistant",
  },
});

const breaksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/breaks",
  component: BreaksView,
  staticData: {
    title: "Breaks",
  },
});

const routeTree = rootRoute.addChildren([
  todayRoute,
  listRoute,
  historyRoute,
  assistantRoute,
  breaksRoute,
]);

const queryClient = new QueryClient();

const router = createRouter({
  routeTree,
  history: createMemoryHistory(),
  defaultPreloadStaleTime: 0,
  scrollRestoration: true,
  context: {
    queryClient,
  },
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
  interface StaticDataRouteOption {
    title?: string;
    component?: any;
  }
}

export { router, queryClient };
