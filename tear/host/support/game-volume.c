/* The volume the game is installed in, for a test that has none (`server.ts`):
 * preloaded into the image's script, it gives the directory $GAME_VOLUME where
 * the script looks for or goes to /reforger. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static const char *there(const char *path, char *moved) {
  const char *volume = getenv("GAME_VOLUME");
  if (!volume || strncmp(path, "/reforger", 9) || (path[9] && path[9] != '/')) return path;
  snprintf(moved, PATH_MAX, "%s%s", volume, path + 9);
  return moved;
}

#define CALL(name, parameters, ...)                                         \
  int name parameters {                                                     \
    char moved[PATH_MAX];                                                   \
    return ((int(*) parameters)dlsym(RTLD_NEXT, #name))(__VA_ARGS__);       \
  }

CALL(chdir, (const char *path), there(path, moved))
CALL(eaccess, (const char *path, int mode), there(path, moved), mode)
CALL(faccessat, (int from, const char *path, int mode, int flags), from, there(path, moved), mode, flags)
CALL(stat, (const char *restrict path, struct stat *restrict out), there(path, moved), out)
CALL(stat64, (const char *restrict path, struct stat64 *restrict out), there(path, moved), out)
CALL(execve, (const char *path, char *const *arguments, char *const *environment), there(path, moved), arguments, environment)
