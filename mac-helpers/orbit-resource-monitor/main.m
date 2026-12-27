// Orbit process monitor. One NDJSON control stream owned by the sidecar.
// Only record executable names. Arguments and environment can contain tokens.
#import <Foundation/Foundation.h>
#import <libproc.h>
#import <sys/proc.h>
#import <mach/mach_time.h>
#import <poll.h>
#import <unistd.h>

static pid_t root;
static unsigned long sequence;
static NSInteger interval;
static BOOL streaming;
static NSArray *external;
static NSDictionary *previous;
static NSMutableArray<NSData *> *history;
static NSUInteger historyBytes;
static double previousTime;

static long long nowMs(void) {
    return (long long)(NSDate.date.timeIntervalSince1970 * 1000);
}
static double ticksToMs(uint64_t ticks) {
    static mach_timebase_info_data_t clock;
    if (!clock.denom) mach_timebase_info(&clock);
    return (double)ticks * clock.numer / clock.denom / 1e6;
}
static void sendLine(NSData *data) {
    if (!data || fwrite(data.bytes, 1, data.length, stdout) != data.length ||
        putchar('\n') == EOF || fflush(stdout)) exit(1);
}
static void emit(NSDictionary *event) {
    sendLine([NSJSONSerialization dataWithJSONObject:event options:0 error:nil]);
}
static void failure(NSString *message) {
    emit(@{@"type": @"error", @"version": @3, @"recoverable": @YES,
           @"code": @"monitor", @"message": message});
}

static void sample(NSString *request, BOOL tableOnly) {
    double start = ticksToMs(mach_absolute_time());
    long long date = nowMs();
    int count = proc_listallpids(NULL, 0);
    if (count < 1) return failure(@"Mac process list unavailable");
    NSMutableData *storage = [NSMutableData dataWithLength:(count + 512) * sizeof(pid_t)];
    pid_t *pids = storage.mutableBytes;
    count = proc_listallpids(pids, (int)storage.length);
    if (count < 1) return failure(@"Mac process list unavailable");
    NSMutableDictionary *table = [NSMutableDictionary dictionary];
    NSMutableDictionary *children = [NSMutableDictionary dictionary];
    for (int i = 0; i < count; i++) {
        struct proc_bsdinfo info = {0};
        if (pids[i] <= 0 || proc_pidinfo(pids[i], PROC_PIDTBSDINFO, 0, &info, sizeof info) != sizeof info) continue;
        NSNumber *pid = @(pids[i]), *parent = @(info.pbi_ppid);
        NSString *name = [NSString stringWithUTF8String:info.pbi_name[0] ? info.pbi_name : info.pbi_comm] ?: @"";
        NSMutableDictionary *row = [@{@"pid":pid, @"ppid":parent, @"name":name} mutableCopy];
        table[pid] = row;
        if (tableOnly) continue;
        row[@"startTimeMs"] = @(info.pbi_start_tvsec * 1000 + info.pbi_start_tvusec / 1000);
        row[@"status"] = info.pbi_status == SRUN ? @"running" :
            info.pbi_status == SSLEEP ? @"sleeping" : info.pbi_status == SSTOP ? @"stopped" :
            info.pbi_status == SZOMB ? @"zombie" : @"other";
        if (!children[parent]) children[parent] = [NSMutableArray array];
        [children[parent] addObject:pid];
    }
    if (tableOnly) {
        emit(@{@"version":@3, @"type":@"processTable", @"requestId":request, @"processes":table.allValues});
        return;
    }
    NSMutableArray *roots = [NSMutableArray array];
    NSMutableOrderedSet *queue = [NSMutableOrderedSet orderedSetWithObject:@(root)];
    for (NSDictionary *target in external) {
        NSNumber *pid = target[@"pid"];
        NSNumber *birth = table[pid][@"startTimeMs"];
        if (!birth || (target[@"startTimeMs"] && ![target[@"startTimeMs"] isEqual:birth])) continue;
        // An unpinned host is allowed only when it directly owns this sidecar.
        if (!target[@"startTimeMs"] && ![table[@(root)][@"ppid"] isEqual:pid]) continue;
        [roots addObject:@{@"pid":pid, @"startTimeMs":birth}];
        [queue addObject:pid];
    }
    NSMutableArray *samples = [NSMutableArray array];
    NSMutableDictionary *next = [NSMutableDictionary dictionary];
    NSInteger denied = count - (NSInteger)table.count;
    for (NSUInteger i = 0; i < queue.count; i++) {
        NSNumber *pid = queue[i];
        if (children[pid]) [queue addObjectsFromArray:children[pid]];
        NSMutableDictionary *row = table[pid];
        if (!row) continue;
        struct proc_taskinfo task = {0};
        struct rusage_info_v2 usage = {0};
        if (proc_pidinfo(pid.intValue, PROC_PIDTASKINFO, 0, &task, sizeof task) != sizeof task ||
            proc_pid_rusage(pid.intValue, RUSAGE_INFO_V2, (rusage_info_t *)&usage) != 0) {
            denied++;
            continue;
        }
        double cpu = ticksToMs(usage.ri_user_time + usage.ri_system_time);
        NSArray *last = previous[pid];
        double percent = 0;
        if (last && [last[0] isEqual:row[@"startTimeMs"]] && start > previousTime)
            percent = MAX(0, cpu - [last[1] doubleValue]) * 100 / (start - previousTime);
        next[pid] = @[row[@"startTimeMs"], @(cpu)];
        [row addEntriesFromDictionary:@{
            @"runTimeMs": @(MAX(0LL, date - [row[@"startTimeMs"] longLongValue])),
            @"command": row[@"name"], @"cpuPercent": @(percent), @"cpuTimeMs": @((long long)cpu),
            @"residentBytes": @(task.pti_resident_size), @"virtualBytes": @(task.pti_virtual_size),
            @"ioReadBytes": @(usage.ri_diskio_bytesread), @"ioWriteBytes": @(usage.ri_diskio_byteswritten),
            @"ioSemantics": @"storage"
        }];
        [samples addObject:row];
    }
    previous = next;
    previousTime = start;
    if (!next[@(root)]) return failure(@"Cannot measure the Orbit sidecar");
    NSMutableDictionary *event = [@{
        @"version":@3, @"type":@"snapshot", @"sequence":@(++sequence), @"sampledAtUnixMs":@(date),
        @"collectionDurationMicros":@((long long)((ticksToMs(mach_absolute_time()) - start) * 1000)),
        @"scannedProcessCount":@(count), @"retainedProcessCount":@(samples.count),
        @"inaccessibleProcessCount":@(MAX(0,denied)), @"externalProcesses":roots, @"processes":samples
    } mutableCopy];
    if (request) event[@"requestId"] = request;
    NSData *bytes = [NSJSONSerialization dataWithJSONObject:event options:0 error:nil];
    if (request || streaming) sendLine(bytes);
    if (request) [event removeObjectForKey:@"requestId"];
    NSData *stored = request ? [NSJSONSerialization dataWithJSONObject:event options:0 error:nil] : bytes;
    [history addObject:stored];
    historyBytes += stored.length;
    while (historyBytes > 16 * 1024 * 1024 || history.count > 3600) {
        historyBytes -= history.firstObject.length;
        [history removeObjectAtIndex:0];
    }
}

static void handle(NSDictionary *command) {
    if (![command isKindOfClass:NSDictionary.class] || ![command[@"version"] isEqual:@3])
        return failure(@"Expected Orbit process protocol v3");
    NSString *type = command[@"type"], *request = command[@"requestId"];
    if ([type isEqual:@"shutdown"]) exit(0);
    if ([type isEqual:@"configure"]) {
        pid_t parent = [command[@"rootPid"] intValue];
        if (parent <= 1 || parent != getppid()) return failure(@"Invalid sidecar parent");
        root = parent;
        interval = [command[@"sampleIntervalMs"] integerValue];
        external = command[@"externalProcesses"];
    } else if (!root) return failure(@"Configure the process monitor first");
    else if ([type isEqual:@"setSampleInterval"]) interval = [command[@"sampleIntervalMs"] integerValue];
    else if ([type isEqual:@"setExternalProcesses"]) external = command[@"processes"];
    else if ([type isEqual:@"setStreaming"]) streaming = [command[@"enabled"] boolValue];
    else if ([type isEqual:@"sampleNow"] && request) sample(request, NO);
    else if ([type isEqual:@"processTable"] && request) sample(request, YES);
    else if ([type isEqual:@"readHistory"] && request) {
        long long cutoff = nowMs() - [command[@"windowMs"] longLongValue];
        NSMutableArray *chunk = [NSMutableArray array];
        for (NSData *bytes in history) {
            @autoreleasepool {
                NSDictionary *snapshot = [NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil];
                if ([snapshot[@"sampledAtUnixMs"] longLongValue] < cutoff) continue;
                [chunk addObject:snapshot];
                if (chunk.count == 32) {
                    emit(@{@"version":@3,@"type":@"historyChunk",@"requestId":request,@"snapshots":chunk,@"done":@NO});
                    [chunk removeAllObjects];
                }
            }
        }
        emit(@{@"version":@3,@"type":@"historyChunk",@"requestId":request,@"snapshots":chunk,@"done":@YES});
    } else failure(@"Unknown monitor command");
}

int main(void) {
    @autoreleasepool {
        history = [NSMutableArray array];
        emit(@{@"type":@"hello", @"version":@3, @"sidecarVersion":@"1.0.0",
               @"sidecarPid":@(getpid()), @"platform":@"darwin", @"arch":@"arm64",
               @"capabilities":@{@"cumulativeCpuTime":@YES, @"currentCpuPercent":@YES,
                  @"residentMemory":@YES, @"virtualMemory":@YES, @"ioBytes":@YES,
                  @"processStartTime":@YES, @"processTree":@YES}});
        struct pollfd input = {STDIN_FILENO, POLLIN, 0};
        NSMutableData *line = [NSMutableData data];
        double deadline = 0;
        for (;;) @autoreleasepool {
            if (root && root != getppid()) return 0;
            double now = ticksToMs(mach_absolute_time());
            if (interval > 0 && now >= deadline) {
                sample(nil, NO);
                deadline = now + MAX(interval, 100);
            }
            int result = poll(&input, 1, interval > 0 ? (int)ceil(MAX(0, deadline - now)) : -1);
            if (result < 0 && errno == EINTR) continue;
            if (result < 0) return 1;
            if (!result) continue;
            char bytes[4096];
            ssize_t size = read(STDIN_FILENO, bytes, sizeof bytes);
            if (size <= 0) return 0;
            for (ssize_t i = 0; i < size; i++) {
                if (bytes[i] != '\n') {
                    if (line.length > 1024 * 1024) return 1;
                    [line appendBytes:bytes + i length:1];
                } else {
                    NSInteger oldInterval = interval;
                    handle([NSJSONSerialization JSONObjectWithData:line options:0 error:nil]);
                    if (interval != oldInterval) deadline = 0;
                    line.length = 0;
                }
            }
        }
    }
}
