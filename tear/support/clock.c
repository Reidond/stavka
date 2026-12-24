/* Wall time that a test can move (`clock.ts`): preloaded into the stack's
 * processes, it adds the seconds in the file $CLOCK_AHEAD to what the machine
 * says. Timers run on the monotonic clock, which it moves only when there is a
 * $CLOCK_TIMERS. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/time.h>
#include <time.h>

static const long long *ahead;
static int timers;

__attribute__((constructor)) static void start(void) {
  const char *path = getenv("CLOCK_AHEAD");
  int file = path ? open(path, O_RDONLY) : -1;
  void *seconds = mmap(0, sizeof *ahead, PROT_READ, MAP_SHARED, file, 0);
  if (seconds != MAP_FAILED) ahead = seconds;
  timers = getenv("CLOCK_TIMERS") != 0;
}

int clock_gettime(clockid_t clock, struct timespec *now) {
  static int (*machine)(clockid_t, struct timespec *);
  if (!machine) machine = dlsym(RTLD_NEXT, "clock_gettime");
  int failed = machine(clock, now);
  int wall = clock == CLOCK_REALTIME || clock == CLOCK_REALTIME_COARSE;
  int timer = clock == CLOCK_MONOTONIC || clock == CLOCK_MONOTONIC_COARSE;
  if (!failed && ahead && (wall || (timer && timers))) now->tv_sec += *ahead;
  return failed;
}

int gettimeofday(struct timeval *restrict now, void *restrict zone) {
  (void)zone;
  struct timespec at;
  int failed = clock_gettime(CLOCK_REALTIME, &at);
  now->tv_sec = at.tv_sec;
  now->tv_usec = at.tv_nsec / 1000;
  return failed;
}

time_t time(time_t *out) {
  struct timespec at;
  clock_gettime(CLOCK_REALTIME, &at);
  if (out) *out = at.tv_sec;
  return at.tv_sec;
}
