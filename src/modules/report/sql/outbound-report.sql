
DECLARE @FallbackValue NVARCHAR(10) = 'Unknown';

WITH base_data AS (
   SELECT 
      i.EPC_Code, 
      i.po, 
      i.mo_no, 
      CASE 
         WHEN LEFT(CAST(i.size_code AS NVARCHAR(10)), 1) = '0' THEN i.size_code
         WHEN ISNUMERIC(i.size_code) = 1 
            AND i.size_code NOT IN ('', '.', '-', '+')  -- Exclude edge cases
            AND CAST(i.size_code AS FLOAT) < 10 
            THEN CAST(CONCAT('0', i.size_code) AS NVARCHAR(10))
         ELSE CAST(i.size_code AS NVARCHAR(10)) 
      END AS size_code, 
      i.record_time,
      r.shoestyle_codefactory, 
      p.color_sn,
      i.FC_server_code
   FROM DV_DATA_LAKE.dbo.dv_InvRFIDrecorddet_backup_Daily i WITH (NOLOCK)
   LEFT JOIN DV_DATA_LAKE.dbo.dv_rfidmatchmst_cust r WITH (FORCESEEK) 
      ON i.EPC_Code = r.EPC_Code
   LEFT JOIN wuerp_vnrd.dbo.ta_productmst p WITH (FORCESEEK)
      ON p.mat_code = r.mat_code AND p.isactive = 'Y'
   WHERE
      i.isactive = 'Y'
      AND i.rfid_status = 'B'
      AND i.station_suffix = '103'
      -- AND i.FC_server_code = @0
      AND i.po IS NOT NULL
      AND i.mo_no NOT IN ('13D05B006', '13A08C003')
      AND i.EPC_Code NOT LIKE '303429%'
      AND i.EPC_Code NOT LIKE 'E28%'
      AND i.record_time >= CAST(DATEADD(YEAR, -1, GETDATE()) AS DATE)
   UNION ALL
	SELECT 
      i.EPC_Code, 
      i.po, 
      i.mo_no, 
      -- i.size_code,
      CASE 
         WHEN LEFT(CAST(i.size_code AS NVARCHAR(10)), 1) = '0' THEN i.size_code
         WHEN ISNUMERIC(i.size_code) = 1 
            AND i.size_code NOT IN ('', '.', '-', '+')  -- Exclude edge cases
            AND CAST(i.size_code AS FLOAT) < 10 
            THEN CAST(CONCAT('0', i.size_code) AS NVARCHAR(10))
         ELSE CAST(i.size_code AS NVARCHAR(10)) 
      END AS size_code, 
      i.record_time,
      r.shoestyle_codefactory, 
      p.color_sn,
      i.FC_server_code
   FROM DV_DATA_LAKE.dbo.dv_InvRFIDrecorddet i WITH (NOLOCK)
   LEFT JOIN DV_DATA_LAKE.dbo.dv_rfidmatchmst_cust r WITH (FORCESEEK) 
      ON i.EPC_Code = r.EPC_Code
   LEFT JOIN wuerp_vnrd.dbo.ta_productmst p WITH (FORCESEEK)
      ON p.mat_code = r.mat_code AND p.isactive = 'Y'
   WHERE
      i.isactive = 'Y'
      AND i.rfid_status = 'B'
      AND i.station_suffix = '103'
      -- AND i.FC_server_code = @0
      AND i.po IS NOT NULL
      AND i.mo_no NOT IN ('13D05B006', '13A08C003')
      AND i.EPC_Code NOT LIKE '303429%'
      AND i.EPC_Code NOT LIKE 'E28%'
),

-- * Daily data (Filtered by date)
daily_data AS (
   SELECT *
   FROM base_data
   WHERE CAST(record_time AS DATE) = CAST(@1 AS DATE)
),

-- * Size quantity by purchase order 
po_size_qty AS (
   SELECT 
      IIF(ISNULL(or1.or_custpoone, '') = '', or1.or_custpo, or1.or_custpoone) AS po,
      CASE 
         WHEN ISNUMERIC(b.size_numcode) = 1 THEN CAST(b.size_numcode AS NVARCHAR) 
         WHEN LEFT(b.size_numcode, 1) IN ('T', 'K') THEN SUBSTRING(b.size_numcode, 2, LEN(b.size_numcode))
      END AS [size_numcode], 
   SUM(CAST(b.size_qty AS INT)) AS qty
   FROM wuerp_vnrd.dbo.ta_ordersizerun a
   LEFT JOIN wuerp_vnrd.dbo.ta_ordermst or1
      ON or1.or_no = a.or_no
      AND a.isactive = 'Y'
      AND or1.isactive = 'Y'
   CROSS APPLY (
      VALUES
         ([size_numcode01], [size_qty01] - ISNULL([size_qtycancel01], 0)),
         ([size_numcode02], [size_qty02] - ISNULL([size_qtycancel02], 0)),
         ([size_numcode03], [size_qty03] - ISNULL([size_qtycancel03], 0)),
         ([size_numcode04], [size_qty04] - ISNULL([size_qtycancel04], 0)),
         ([size_numcode05], [size_qty05] - ISNULL([size_qtycancel05], 0)),
         ([size_numcode06], [size_qty06] - ISNULL([size_qtycancel06], 0)),
         ([size_numcode07], [size_qty07] - ISNULL([size_qtycancel07], 0)),
         ([size_numcode08], [size_qty08] - ISNULL([size_qtycancel08], 0)),
         ([size_numcode09], [size_qty09] - ISNULL([size_qtycancel09], 0)),
         ([size_numcode10], [size_qty10] - ISNULL([size_qtycancel10], 0)),
         ([size_numcode11], [size_qty11] - ISNULL([size_qtycancel11], 0)),
         ([size_numcode12], [size_qty12] - ISNULL([size_qtycancel12], 0)),
         ([size_numcode13], [size_qty13] - ISNULL([size_qtycancel13], 0)),
         ([size_numcode14], [size_qty14] - ISNULL([size_qtycancel14], 0)),
         ([size_numcode15], [size_qty15] - ISNULL([size_qtycancel15], 0)),
         ([size_numcode16], [size_qty16] - ISNULL([size_qtycancel16], 0)),
         ([size_numcode17], [size_qty17] - ISNULL([size_qtycancel17], 0)),
         ([size_numcode18], [size_qty18] - ISNULL([size_qtycancel18], 0)),
         ([size_numcode19], [size_qty19] - ISNULL([size_qtycancel19], 0)),
         ([size_numcode20], [size_qty20] - ISNULL([size_qtycancel20], 0)),
         ([size_numcode21], [size_qty21] - ISNULL([size_qtycancel21], 0)),
         ([size_numcode22], [size_qty22] - ISNULL([size_qtycancel22], 0)),
         ([size_numcode23], [size_qty23] - ISNULL([size_qtycancel23], 0)),
         ([size_numcode24], [size_qty24] - ISNULL([size_qtycancel24], 0)),
         ([size_numcode25], [size_qty25] - ISNULL([size_qtycancel25], 0)),
         ([size_numcode26], [size_qty26] - ISNULL([size_qtycancel26], 0)),
         ([size_numcode27], [size_qty27] - ISNULL([size_qtycancel27], 0)),
         ([size_numcode28], [size_qty28] - ISNULL([size_qtycancel28], 0)),
         ([size_numcode29], [size_qty29] - ISNULL([size_qtycancel29], 0)),
         ([size_numcode30], [size_qty30] - ISNULL([size_qtycancel30], 0)),
         ([size_numcode31], [size_qty31] - ISNULL([size_qtycancel31], 0)),
         ([size_numcode32], [size_qty32] - ISNULL([size_qtycancel32], 0)),
         ([size_numcode33], [size_qty33] - ISNULL([size_qtycancel33], 0)),
         ([size_numcode34], [size_qty34] - ISNULL([size_qtycancel34], 0)),
         ([size_numcode35], [size_qty35] - ISNULL([size_qtycancel35], 0)),
         ([size_numcode36], [size_qty36] - ISNULL([size_qtycancel36], 0)),
         ([size_numcode37], [size_qty37] - ISNULL([size_qtycancel37], 0)),
         ([size_numcode38], [size_qty38] - ISNULL([size_qtycancel38], 0)),
         ([size_numcode39], [size_qty39] - ISNULL([size_qtycancel39], 0)),
         ([size_numcode40], [size_qty40] - ISNULL([size_qtycancel40], 0))
   ) b ([size_numcode],[size_qty])
   WHERE b.size_qty <> 0
      AND a.isactive = 'Y'
      AND or1.isactive = 'Y'
   GROUP BY 
      IIF(ISNULL(or1.or_custpoone, '') = '', or1.or_custpo, or1.or_custpoone), 
      CASE 
         WHEN ISNUMERIC(b.size_numcode) = 1 THEN CAST(b.size_numcode AS NVARCHAR) 
         WHEN LEFT(b.size_numcode, 1) IN ('T', 'K') THEN SUBSTRING(b.size_numcode, 2, LEN(b.size_numcode))
      END
),

-- * Accumulated quantity calculation
po_acc_outbound_qty AS (
   SELECT po, COUNT(DISTINCT EPC_Code) AS po_acc_outbound_qty
   FROM base_data
   GROUP BY po
),

-- * Purchase order information
po_info AS (
   SELECT
      IIF(ISNULL(a.or_custpoone, '') = '', a.or_custpo, a.or_custpoone) AS po,
      CAST(SUM((a.or_totalqty)) - SUM(a.or_totalcqty) AS INT) AS po_qty
   FROM wuerp_vnrd.dbo.ta_ordermst a
   WHERE a.isactive = 'Y'
   GROUP BY IIF(ISNULL(a.or_custpoone, '') = '', a.or_custpo, a.or_custpoone)
),

-- * Daily productivity by size groupped by Manufacturing Order (MO)
daily_mo_productivity AS (
   SELECT
      dd.po,
      dd.mo_no,
      dd.shoestyle_codefactory,
      dd.color_sn,
      dd.size_code,
      COUNT(DISTINCT dd.EPC_Code) AS qty
   FROM daily_data dd
   GROUP BY 
      dd.po, dd.mo_no, dd.shoestyle_codefactory, dd.color_sn, dd.size_code
),
-- * Aggregate size data for each purchase order
agg_size_data AS (
   SELECT 
      ps.po,
      CASE 
         WHEN CAST(ps.size_numcode AS FLOAT) < 10 THEN CAST(CONCAT('0', ps.size_numcode) AS NVARCHAR(10))
         ELSE CAST(ps.size_numcode AS NVARCHAR(10)) 
      END AS size_numcode,
      ps.qty AS po_size_qty,
      (
         SELECT COUNT(DISTINCT EPC_Code) 
         FROM daily_data dd 
         WHERE dd.po = ps.po AND dd.size_code = CASE 
            WHEN ISNUMERIC(ps.size_numcode) = 1 AND CAST(ps.size_numcode AS FLOAT) < 10 THEN CAST(CONCAT('0', ps.size_numcode) AS NVARCHAR(10))
            ELSE CAST(ps.size_numcode AS NVARCHAR(10)) 
         END
      ) AS daily_qty,
      (
         SELECT COUNT(DISTINCT EPC_Code) FROM base_data bd 
         WHERE bd.po = ps.po AND bd.size_code = CASE 
            WHEN ISNUMERIC(ps.size_numcode) = 1 AND CAST(ps.size_numcode AS FLOAT) < 10 THEN CAST(CONCAT('0', ps.size_numcode) AS NVARCHAR(10))
            ELSE CAST(ps.size_numcode AS NVARCHAR(10)) 
         END
      ) AS acc_qty
   FROM po_size_qty ps
)
-- * Main query * --
SELECT
   dd.po,
   COALESCE(dd.shoestyle_codefactory, @FallbackValue) AS factory_shoes_style,
   COALESCE(dd.color_sn, @FallbackValue) AS color_sn,
   ISNULL(pi.po_qty, 0) AS order_qty,
   COUNT(DISTINCT dd.EPC_Code) AS daily_outbound_qty,
   paoq.po_acc_outbound_qty accumulated_qty,
   CAST(ISNULL(pi.po_qty - paoq.po_acc_outbound_qty, 0) AS INT) AS missing_qty,
   (
      SELECT 
         dmp.mo_no,
         (
            SELECT dmp2.size_code AS size_numcode, dmp2.qty
            FROM daily_mo_productivity dmp2
            WHERE 
               dmp2.po = dmp.po  
               AND dmp2.mo_no = dmp.mo_no 
               AND dmp2.shoestyle_codefactory = dmp.shoestyle_codefactory 
               AND dmp2.color_sn = dmp.color_sn
            FOR JSON PATH
         ) AS sizes
      FROM daily_mo_productivity dmp
      WHERE 
         dmp.po = dd.po 
         AND dmp.shoestyle_codefactory = dd.shoestyle_codefactory 
         AND dmp.color_sn = dd.color_sn
      GROUP BY 
         dmp.po, dmp.mo_no, dmp.shoestyle_codefactory, dmp.color_sn
      FOR JSON PATH
   ) AS detail,
   ISNULL(
     (SELECT 
         size_numcode,
         po_size_qty,
         COALESCE(daily_qty, 0) AS daily_qty,
         (po_size_qty - COALESCE(acc_qty, 0)) AS missing_qty
      FROM agg_size_data
      WHERE po = dd.po
      ORDER BY size_numcode ASC
      FOR JSON PATH), 
   '[]'
   ) overall
FROM daily_data dd
LEFT JOIN po_acc_outbound_qty paoq ON paoq.po = dd.po
LEFT JOIN po_info pi ON pi.po = dd.po
GROUP BY dd.po, dd.shoestyle_codefactory, dd.color_sn, pi.po_qty, paoq.po_acc_outbound_qty
ORDER BY dd.po ASC
OPTION (
	OPTIMIZE FOR UNKNOWN,                           -- * Avoid "Paramenter Sniffing" issues
   RECOMPILE
);