/* A pretend Android phone for GNOME's own MTP program (gvfsd-mtp), loaded with LD_PRELOAD by test/gvfs-phone.js:
 * it stands in for libmtp and udev, over a real folder. What libmtp asks an Android phone for each file it looks at
 * (two questions, even if it asked before: ptp_object_want and obj2file in its source) waits like on a cable.
 *   FAKE_STORE  the phone's memory     FAKE_LOG  a line per operation
 *   FAKE_US     microseconds per question     FAKE_MBS  its writing speed */
#define _GNU_SOURCE
#include <dirent.h>
#include <fcntl.h>
#include <libmtp.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

extern void *g_object_new(unsigned long, const char *, ...);
extern unsigned long g_object_get_type(void);
extern void *g_list_append(void *, void *);

#define MAX 200000
static char *paths[MAX];       /* by object id */
static uint32_t objects = 1;
static LIBMTP_mtpdevice_t phone;
static LIBMTP_devicestorage_t store;

static void ask(int questions) { const char *us = getenv("FAKE_US"); usleep((us ? atoi(us) : 0) * questions); }
static void say(const char *f, ...) {
  FILE *log = fopen(getenv("FAKE_LOG"), "a"); va_list a;
  va_start(a, f); vfprintf(log, f, a); va_end(a); fputc('\n', log); fclose(log);
}
static uint32_t idOf(const char *p) {
  for (uint32_t i = 1; i < objects; i++) if (paths[i] && !strcmp(paths[i], p)) return i;
  paths[objects] = strdup(p);
  return objects++;
}
static const char *pathOf(uint32_t id) { return id == 0 || id == 0xffffffffu ? getenv("FAKE_STORE") : id < objects ? paths[id] : NULL; }
static char *under(uint32_t parent, const char *name) { char *p; if (asprintf(&p, "%s/%s", pathOf(parent), name) < 0) abort(); return p; }

static LIBMTP_file_t *describe(uint32_t id) {
  struct stat st; const char *p = pathOf(id);
  if (!p || stat(p, &st)) return NULL;
  LIBMTP_file_t *f = LIBMTP_new_file_t();
  f->item_id = id; f->storage_id = store.id; f->filename = strdup(strrchr(p, '/') + 1);
  f->filesize = st.st_size; f->modificationdate = st.st_mtime;
  f->filetype = S_ISDIR(st.st_mode) ? LIBMTP_FILETYPE_FOLDER : LIBMTP_FILETYPE_UNKNOWN;
  return f;
}
LIBMTP_file_t *LIBMTP_Get_Filemetadata(LIBMTP_mtpdevice_t *d, uint32_t id) { ask(2); say("look"); return describe(id); }
int LIBMTP_Get_Children(LIBMTP_mtpdevice_t *d, uint32_t s, uint32_t parent, uint32_t **out) {
  DIR *dir = opendir(pathOf(parent)); struct dirent *e; int n = 0;
  ask(1);
  if (!dir) return -1;
  *out = NULL;
  while ((e = readdir(dir))) {
    if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
    char *p = under(parent, e->d_name);
    *out = realloc(*out, (n + 1) * sizeof **out); (*out)[n++] = idOf(p); free(p);
  }
  closedir(dir);
  return n;
}
LIBMTP_file_t *LIBMTP_Get_Files_And_Folders(LIBMTP_mtpdevice_t *d, uint32_t s, uint32_t parent) {
  uint32_t *ids; int n = LIBMTP_Get_Children(d, s, parent, &ids);
  LIBMTP_file_t *first = NULL, **next = &first;
  say("search %d %s", n, parent == 0 || parent == 0xffffffffu ? "from the top" : pathOf(parent) + strlen(getenv("FAKE_STORE")));
  for (int i = 0; i < n; i++) if ((*next = describe(ids[i]))) next = &(*next)->next;
  if (n > 0) { ask(2 * n); free(ids); }
  return first;
}

void LIBMTP_Init(void) { }
LIBMTP_error_number_t LIBMTP_Detect_Raw_Devices(LIBMTP_raw_device_t **list, int *n) {
  *list = calloc(1, sizeof **list); (*list)->bus_location = 4; (*list)->devnum = 14; *n = 1;
  return LIBMTP_ERROR_NONE;
}
LIBMTP_mtpdevice_t *LIBMTP_Open_Raw_Device_Uncached(LIBMTP_raw_device_t *raw) {
  store.id = 0x10001; store.StorageType = 3; store.FilesystemType = 2; store.MaxCapacity = 256000000000; store.FreeSpaceInBytes = 100000000000;
  store.StorageDescription = "Internal shared storage"; store.VolumeIdentifier = "";
  phone.object_bitsize = 64; phone.storage = &store;
  return &phone;
}
void LIBMTP_Release_Device(LIBMTP_mtpdevice_t *d) { }
int LIBMTP_Check_Capability(LIBMTP_mtpdevice_t *d, LIBMTP_devicecap_t c) { return 1; }
int LIBMTP_Get_Storage(LIBMTP_mtpdevice_t *d, int sort) { ask(2); return 0; }
char *LIBMTP_Get_Friendlyname(LIBMTP_mtpdevice_t *d) { return strdup("OnePlus 7 Pro"); }
LIBMTP_error_t *LIBMTP_Get_Errorstack(LIBMTP_mtpdevice_t *d) { return NULL; }
void LIBMTP_Dump_Errorstack(LIBMTP_mtpdevice_t *d) { }
void LIBMTP_Clear_Errorstack(LIBMTP_mtpdevice_t *d) { }
int LIBMTP_Read_Event_Async(LIBMTP_mtpdevice_t *d, LIBMTP_event_cb_fn f, void *data) { return 0; }
int LIBMTP_Handle_Events_Timeout_Completed(struct timeval *t, int *done) { sleep(1); return 0; }

uint32_t LIBMTP_Create_Folder(LIBMTP_mtpdevice_t *d, char *name, uint32_t parent, uint32_t s) {
  char *p = under(parent, name); ask(3); say("folder %s", name);
  return mkdir(p, 0777) ? 0 : idOf(p);
}
int LIBMTP_Delete_Object(LIBMTP_mtpdevice_t *d, uint32_t id) { ask(1); say("delete"); int r = remove(pathOf(id)); if (!r) { free(paths[id]); paths[id] = NULL; } return r; }
int LIBMTP_Set_File_Name(LIBMTP_mtpdevice_t *d, LIBMTP_file_t *f, const char *name) {
  char *p; const char *old = pathOf(f->item_id);
  if (asprintf(&p, "%.*s/%s", (int)(strrchr(old, '/') - old), old, name) < 0) abort();
  ask(3); say("rename %s", name);
  if (rename(old, p)) return -1;
  free(paths[f->item_id]); paths[f->item_id] = p; free(f->filename); f->filename = strdup(name);
  return 0;
}
/* As Android does it: what arrives incomplete is removed */
int LIBMTP_Send_File_From_File(LIBMTP_mtpdevice_t *d, const char *from, LIBMTP_file_t *f, const LIBMTP_progressfunc_t tell, const void *data) {
  char *to = under(f->parent_id, f->filename), *part = malloc(1 << 20);
  int in = open(from, O_RDONLY), out = open(to, O_CREAT | O_EXCL | O_WRONLY, 0666), n, stop = 0; uint64_t sent = 0;
  int mbs = getenv("FAKE_MBS") ? atoi(getenv("FAKE_MBS")) : 100;
  if (in < 0 || out < 0) return -1;
  ask(3);
  while (!stop && (n = read(in, part, 1 << 20)) > 0) {
    if (write(out, part, n) != n) stop = 1;
    usleep(n / mbs); sent += n;
    if (tell && tell(sent, f->filesize, data)) stop = 1;
  }
  close(in); close(out); free(part); ask(2);
  if (stop) { unlink(to); return -1; }
  f->item_id = idOf(to); say("send %s", f->filename); free(to);
  return 0;
}

/* udev: one USB device */
void *g_udev_client_new(const char *const *kinds) { return g_object_new(g_object_get_type(), NULL); }
void *g_udev_client_query_by_subsystem(void *c, const char *kind) { return g_list_append(NULL, g_object_new(g_object_get_type(), NULL)); }
const char *g_udev_device_get_property(void *d, const char *key) {
  return !strcmp(key, "ID_SERIAL") ? "OnePlus_GM1911_1a2b3c" : !strcmp(key, "BUSNUM") ? "4" : !strcmp(key, "DEVNUM") ? "14" : !strncmp(key, "ID_M", 4) ? "OnePlus" : NULL;
}
int g_udev_device_has_property(void *d, const char *key) { return 0; }
const char *g_udev_device_get_sysfs_attr(void *d, const char *key) { return NULL; }
const char *g_udev_device_get_device_file(void *d) { return NULL; }
