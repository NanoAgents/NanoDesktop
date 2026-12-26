# ADR-113 — A swarm yields to the person

Status: accepted, 2026-12-26. Extends ADR-104 and ADR-108.

## Context

Twelve agents made a laptop with 32 GB of memory unusable. The agents themselves were not the cause: one costs
3 to 5 seconds of processor time and about 190 MB. The leader had told every agent to start a server and a
browser and to take pictures before and after its change. One such run takes about 190 seconds of processor time
and 5 GB. Up to seven ran at once, the computer swapped, commands met their time limit and were started again.

## Decision

1. **Heavy work belongs to one place.** The leader may not put servers, browsers, builds or whole test suites into
   the tasks. Agents read and edit, and may run a quick check of the file they changed. When something heavy is
   needed, the leader asks for one checking task after the results are merged. Reviewers judge by reading. The
   leader finds out first how the project checks its work and writes into every task what is left to that check:
   otherwise each agent sets up a browser of its own, past the project's own queue.
2. **One heavy command at a time.** An agent that cannot do without one runs it through `swarm-turn.mjs`, a queue
   for all swarms on the computer. The turn is a named pipe or a socket, so it ends with its holder. A command
   waits up to 240 seconds and runs up to 330, together less than the ten minutes an agent's tool allows. After
   the wait the agent goes on without it and says so in its report.
3. **The host sets the limit, whatever an agent does.** On Windows the agents of all swarms and the check command
   live in one Job Object with below normal priority. On Linux and macOS their process groups get a lower priority.
   Windows may also confine processes without a window to the one or two weakest cores of a hybrid processor. There
   40 busy processes got 1 core of 22 together, and starting any other program took 2.8 seconds. The host therefore
   asks for full execution speed for every process of the group, twice a second because children do not inherit it:
   the same 40 get 11 to 16 cores and a program starts in 0.1 second. A hard share of the processor was tried and
   left out: it held the computer no more responsive than the priority alone.
4. **Memory is guarded on Windows.** When less than 1 GB stays free for over a second, the host stops the largest command
   of a swarm, with everything it started, if together they hold at least 1 GB: a browser is a dozen small processes. It never stops an agent or its bridge.
5. **Git records of copies change one at a time.** Files of several copies are still written at once. Reading the
   end of a run's branch is tried again before the run is given up.

The number of agents is not reduced. Processor load is not a reason to hold agents back: priority keeps the
computer responsive, and a build of the person's own would silently shrink the swarm.

## Consequences

The queue depends on the agent following its instructions; the limits of the host do not. A strict sandbox may
keep an agent from the queue, and it then goes on without the command. Graphics memory is not limited. Only agents
of a swarm are affected, never ordinary chats.
