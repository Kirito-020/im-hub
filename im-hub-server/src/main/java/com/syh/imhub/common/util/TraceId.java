package com.syh.imhub.common.util;

import java.util.UUID;

public class TraceId {

    private static final ThreadLocal<String> HOLDER = new ThreadLocal<String>();

    public static String get() {
        String current = HOLDER.get();
        if(current == null){
            current = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
            HOLDER.set(current);
        }
        return current;
    }


    public static void set(String traceId) {
        HOLDER.set(traceId);
    }

    public static void clear() {
        HOLDER.remove();
    }
}
