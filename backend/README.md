1、scripts.download_all 用法：
① python -m scripts.download_all full
    全量下载指定股票的日线数据，可指定多只股票
2、src.ingest.axdata_info
    下载股票基本信息、股本变迁
3、scripts.download_all_ticks_optimized
    下载逐笔数据
4、scripts.download_minute_bars
    下载分钟数据
5、scripts.cvd_calc
    下载逐笔数据，或计算cvd指标

python -m scripts.download_all full --symbols sz300005,sh600110,sz002079,sz002418,sz300123,sz000969,sh600332,sh600366,sz002267,sz300053,sh600000,sh688535,sh603271