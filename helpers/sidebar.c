// Drive Gram: Favoritos da barra lateral do Finder.
// Uso: sidebar list | sidebar add <caminho> | sidebar remove <caminho>
// Compilar: clang -O2 -framework CoreServices -framework CoreFoundation sidebar.c -o sidebar
#include <CoreServices/CoreServices.h>
#include <stdio.h>
#include <string.h>

#pragma clang diagnostic ignored "-Wdeprecated-declarations"

static void cfprint(CFStringRef s) {
  char buf[4096] = "";
  if (s) CFStringGetCString(s, buf, sizeof buf, kCFStringEncodingUTF8);
  fputs(buf, stdout);
}

static int pathOf(LSSharedFileListItemRef it, char *out, size_t n) {
  out[0] = 0;
  CFURLRef u = LSSharedFileListItemCopyResolvedURL(it, kLSSharedFileListNoUserInteraction | kLSSharedFileListDoNotMountVolumes, NULL);
  if (!u) return 0;
  Boolean ok = CFURLGetFileSystemRepresentation(u, true, (UInt8 *)out, (CFIndex)n);
  CFRelease(u);
  return ok ? 1 : 0;
}

int main(int argc, char **argv) {
  if (argc < 2) { fprintf(stderr, "uso: sidebar list|add|remove [caminho]\n"); return 2; }
  LSSharedFileListRef list = LSSharedFileListCreate(NULL, kLSSharedFileListFavoriteItems, NULL);
  if (!list) { puts("ERRO lista"); return 1; }
  UInt32 seed;
  CFArrayRef snap = LSSharedFileListCopySnapshot(list, &seed);
  CFIndex cnt = snap ? CFArrayGetCount(snap) : 0;
  const char *cmd = argv[1];
  const char *target = argc >= 3 ? argv[2] : "";
  const char *base = strrchr(target, '/'); base = base ? base + 1 : target;
  char p[4096];

  if (!strcmp(cmd, "list")) {
    for (CFIndex i = 0; i < cnt; i++) {
      LSSharedFileListItemRef it = (LSSharedFileListItemRef)CFArrayGetValueAtIndex(snap, i);
      CFStringRef nm = LSSharedFileListItemCopyDisplayName(it);
      cfprint(nm); if (nm) CFRelease(nm);
      pathOf(it, p, sizeof p);
      printf("\t%s\n", p[0] ? p : "-");
    }
    return 0;
  }
  if (!strcmp(cmd, "add") || !strcmp(cmd, "remove")) {
    if (!target[0]) return 2;
    CFStringRef baseCF = CFStringCreateWithCString(NULL, base, kCFStringEncodingUTF8);
    int found = 0;
    for (CFIndex i = 0; i < cnt; i++) {
      LSSharedFileListItemRef it = (LSSharedFileListItemRef)CFArrayGetValueAtIndex(snap, i);
      CFStringRef nm = LSSharedFileListItemCopyDisplayName(it);
      int sameName = nm && CFStringCompare(nm, baseCF, 0) == kCFCompareEqualTo;
      if (nm) CFRelease(nm);
      int samePath = pathOf(it, p, sizeof p) && !strcmp(p, target);
      if (!strcmp(cmd, "remove")) { if (sameName || samePath) LSSharedFileListItemRemove(list, it); }
      else if (samePath) found = 1;
      else if (sameName) LSSharedFileListItemRemove(list, it); // atalho velho (unidade desmontada): troca pelo novo
    }
    if (!strcmp(cmd, "remove")) { puts("OK"); return 0; }
    if (found) { puts("JA_EXISTE"); return 0; }
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)target, (CFIndex)strlen(target), true);
    LSSharedFileListItemRef added = LSSharedFileListInsertItemURL(list, kLSSharedFileListItemLast, NULL, NULL, url, NULL, NULL);
    if (url) CFRelease(url);
    if (added) { CFRelease(added); puts("ADICIONADO"); return 0; }
    puts("ERRO"); return 1;
  }
  return 2;
}
