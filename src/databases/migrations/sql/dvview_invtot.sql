USE DV_DATA_LAKE;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE VIEW [dbo].[dvview_invtot]
AS
SELECT   ISNULL((TRIM(a.shoestyle_codecust) + '/' + TRIM(d.shoestyle_codefactory)), 'ALL') AS shoes_style,
         ISNULL((TRIM(a.color_sn) + '/' + TRIM(c.mat_ecolor)), 'ALL') AS color,
         ISNULL(a.brand_name, 'ALL') AS brand_name,
         SUM(ISNULL(a.inv_istotalqty, 0) + ISNULL(a.inv_manualqty, 0) - ISNULL(a.inv_ostotalqty, 0) - ISNULL(a.inv_manualqtyout, 0)) AS total_qty,
         (SELECT   IIF (LEN(c.size_numcode) = 1, '0' + c.size_numcode, c.size_numcode) AS size_numcode,
                   CAST (SUM(ISNULL(c.inv_istotalqty, 0) + ISNULL(c.inv_manualqty, 0) - ISNULL(c.inv_ostotalqty, 0) - ISNULL(c.inv_manualqtyout, 0)) AS INT) AS qty
          FROM     DV_DATA_LAKE.dbo.dv_invprodmst AS c WITH (NOLOCK)
          WHERE    c.isactive = 'Y'
                   AND c.inv_type = 'FG'
                   AND (-- 明確指定鞋型與顏色
                   (GROUPING(a.shoestyle_codecust) = 0
                    AND GROUPING(a.color_sn) = 0
                    AND c.shoestyle_codecust = a.shoestyle_codecust
                    AND c.color_sn = a.color_sn)
                   -- 鞋型總計
                   OR (GROUPING(a.shoestyle_codecust) = 0
                       AND GROUPING(a.color_sn) = 1
                       AND c.shoestyle_codecust = a.shoestyle_codecust)
                   -- 顏色總計
                   OR (GROUPING(a.shoestyle_codecust) = 1
                       AND GROUPING(a.color_sn) = 0
                       AND c.color_sn = a.color_sn)
                   -- 全部總計
                   OR (GROUPING(a.shoestyle_codecust) = 1
                       AND GROUPING(a.color_sn) = 1))
          GROUP BY IIF (LEN(c.size_numcode) = 1, '0' + c.size_numcode, c.size_numcode)
          HAVING   SUM(ISNULL(c.inv_istotalqty, 0) + ISNULL(c.inv_manualqty, 0) - ISNULL(c.inv_ostotalqty, 0) - ISNULL(c.inv_manualqtyout, 0)) <> 0
          ORDER BY RIGHT('0000' + IIF (CHARINDEX('.', IIF (LEN(c.size_numcode) = 1, '0' + c.size_numcode, c.size_numcode)) > 0, IIF (LEN(c.size_numcode) = 1, '0' + c.size_numcode, c.size_numcode), IIF (LEN(c.size_numcode) = 1, '0' + c.size_numcode, c.size_numcode) + '.0'), 5) ASC
          FOR      JSON PATH) AS inv_sizes
FROM     DV_DATA_LAKE.dbo.dv_invprodmst AS a WITH (NOLOCK)
         LEFT OUTER JOIN
         wuerp_vnrd.dbo.ta_manufacturmst AS b
         ON b.mo_no = a.MO_NO
            AND b.isactive = 'Y'
         LEFT OUTER JOIN
         wuerp_vnrd.dbo.ta_productmst AS c
         ON c.isactive = 'Y'
            AND c.mat_code = b.mat_code
         LEFT OUTER JOIN
         wuerp_vnrd.dbo.ta_shoefactorymst AS d
         ON d.isactive = 'Y'
            AND d.shoestyle_systemcodefty = c.shoestyle_systemcodefty
WHERE    a.shoestyle_codecust IS NOT NULL
         AND a.inv_type = 'FG'
GROUP BY GROUPING SETS((a.shoestyle_codecust, d.shoestyle_codefactory, a.color_sn, c.mat_ecolor, a.brand_name), (a.shoestyle_codecust, d.shoestyle_codefactory, a.brand_name), (a.color_sn, c.mat_ecolor, a.brand_name), (a.brand_name), ())
HAVING   SUM(ISNULL(a.inv_istotalqty, 0) + ISNULL(a.inv_manualqty, 0) - ISNULL(a.inv_ostotalqty, 0) - ISNULL(a.inv_manualqtyout, 0)) > 0;